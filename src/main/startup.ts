import { makeCommandId } from '../compound-id.js';
import {
  describeWithheldGroups,
  filterAutoStartEligibleGroups,
  planAutoStartRelease,
  releasableGroupIds,
  shouldAutoRunPipeline,
  shouldShowGenericFailureToast,
  withheldGroupIds,
  type AutoStartPlan,
} from '../autostart-schedule.js';
import type {
  Group,
  LogEntry,
  ResumeWindow,
  Workflow,
} from '../domain-types.js';
import { runnableScriptCount } from '../pipeline-graph.js';
import { resumeGate, type ResumeKind } from '../session-resume.js';
import type { RunResult } from '../pre-script-runner.js';
import { startupWorkflow } from '../workflows.js';
import { STARTUP_ORIGIN, type RunOrigin } from '../run-origin.js';

/**
 * Everything that happens once, at launch: restoring the previous session's
 * services, and running the startup workflow («workflow de arranque») before
 * releasing each eligible group's `autoStart` commands.
 *
 * The staged-release bookkeeping lives here rather than in `main.ts` because
 * it is shared state read from THREE places — the boot flow itself, the
 * runner's `onBlockComplete`, and its `onError` — and getting it wrong starves
 * a group that should have started.
 */

interface StartupProcessManager {
  resolveTarget: (processId: string) => {
    kind: 'command' | 'action' | 'prescript';
    target: { command?: string | undefined; confirm?: boolean | undefined };
  } | null;
  start: (
    processId: string,
    origin: RunOrigin,
  ) => { ok: boolean; error?: string | undefined };
  pushLog: (id: string, entry: LogEntry) => void;
  detectExternal?: () => Promise<void>;
}

interface StartupConfigStore {
  getGlobalSettings: () => { resumeWindow: ResumeWindow };
  listGroups: () => Group[];
  listWorkflows: () => Workflow[];
}

export interface StartupDeps {
  processManager: StartupProcessManager;
  configStore: StartupConfigStore;
  workflowRunner: {
    run: (workflowId: string, cause: 'startup') => Promise<RunResult>;
    current: (workflowId: string) => Promise<RunResult> | null;
    /** Which run is the latest, and whether it still runs. */
    runState: (workflowId: string) => { runId: number; status: string } | null;
  };
  /** Consumes (and deletes) the previous session's snapshot, as fresh as
   *  `resumeWindow` (the user's setting) allows. */
  consumeSnapshot: (
    canResume: (id: string, kind: ResumeKind) => boolean,
    resumeWindow: ResumeWindow,
  ) => {
    resume: string[];
    actions: string[];
    workflows: string[];
    reason: string;
  };
  broadcastToast: (kind: string, message: string) => void;
  showCompletionNotification: (title: string, body: string) => void;
  /** Per-platform "was this launch the OS login one" (pre-script gate). */
  wasOpenedAtLogin: () => boolean;
  /** DEVBAR_FORCE_LOGIN=1 — test the boot auto-run flow without rebooting. */
  forceLogin: boolean;
}

export interface Startup {
  resumeSavedServices: () => void;
  autoStartAllMarkedCommands: () => Promise<void>;
  startGroupAutoStartCommands: (group: Group) => void;
  /** Releases the groups whose every awaited block has now completed. */
  onWorkflowBlockComplete: (event: {
    workflowId: string;
    blockId: string;
    /** The run it belongs to: early completions keep only the latest's. */
    runId?: number;
  }) => void;
  /** Whether the runner's generic failure toast would say anything new. */
  shouldShowGenericFailureToast: () => boolean;
}

export function createStartup(deps: StartupDeps): Startup {
  const { processManager, configStore, workflowRunner } = deps;

  // Set only while `autoStartAllMarkedCommands` awaits the BOOT-time run of
  // the startup workflow. Null the rest of the time — including during a
  // manual, tray-triggered run — because releasing autoStart commands is
  // exclusively a boot concern.
  let activeAutoStartRelease: {
    /** The startup workflow whose blocks release the groups. */
    workflowId: string;
    plan: AutoStartPlan;
    groupsById: ReadonlyMap<string, Group>;
    /** Blocks that completed successfully during this boot run. */
    completed: Set<string>;
    /** Awaiting groups already started — each starts at most once. */
    started: Set<string>;
  } | null = null;

  /** Block completions seen before the boot auto-start, per workflow. */
  const earlyCompleted = new Map<
    string,
    { runId: number | undefined; blocks: Set<string> }
  >();
  /** The boot auto-start began: later completions are no longer early. */
  let bootStarted = false;

  /** Start every group the completed blocks now release, each only once. */
  function releaseCompleted(
    active: NonNullable<typeof activeAutoStartRelease>,
  ) {
    for (const groupId of releasableGroupIds(active.plan, active.completed)) {
      if (active.started.has(groupId)) continue;
      active.started.add(groupId);
      const group = active.groupsById.get(groupId);
      if (group) startGroupAutoStartCommands(group);
    }
  }

  function startGroupAutoStartCommands(group: Group): void {
    const eligible = (group.commands || []).filter(
      (cmd) => cmd.autoStart === true,
    );
    const toStart = group.mode === 'single' ? eligible.slice(0, 1) : eligible;
    for (const cmd of toStart) {
      const pid = makeCommandId(group.id, cmd.id);
      try {
        processManager.start(pid, STARTUP_ORIGIN);
      } catch (err) {
        console.error(`autoStart failed for ${group.name}/${cmd.name}:`, err);
      }
    }
  }

  /**
   * Names every group withheld by a startup workflow failure or a declined
   * confirmation. Same computation, same reporting machinery for both causes
   * (the Decided Override: one release rule) — the wording/severity split is
   * `describeWithheldGroups`'s job; this is only the IO side effect.
   */
  function reportWithheldGroups(
    withheldIds: readonly string[],
    groupsById: ReadonlyMap<string, Group>,
    aggregatorId: string | null,
    cause: 'failure' | 'cancelled',
  ): void {
    const report = describeWithheldGroups({ withheldIds, groupsById, cause });
    if (!report) return;
    if (aggregatorId) {
      processManager.pushLog(aggregatorId, {
        ts: Date.now(),
        stream: 'sys',
        level: report.aggregatorLevel,
        line: report.aggregatorLine,
      });
    }
    deps.broadcastToast(report.toastKind, report.message);
    deps.showCompletionNotification('DevBar — workflows', report.message);
  }

  return {
    /**
     * Consume the previous session's snapshot and restart what it says was
     * running. Only commands that are still configured, still have a command,
     * and are NOT confirm-gated are started — an unattended launch must never
     * bypass a confirmation gate.
     */
    resumeSavedServices(): void {
      void processManager
        .detectExternal?.()
        .catch((err: unknown) =>
          console.warn('[external] detect failed:', err),
        );
      // Nothing that would ask first is resumed unattended: no confirm-gated
      // command or action, no workflow whose manual trigger confirms.
      const canResume = resumeGate({
        resolveTarget: (id) => processManager.resolveTarget(id),
        workflow: (id) =>
          configStore.listWorkflows().find((w) => w.id === id) ?? null,
      });
      const decision = deps.consumeSnapshot(
        canResume,
        configStore.getGlobalSettings().resumeWindow,
      );
      const processes = [...decision.resume, ...decision.actions];
      // No window may exist yet (tray app) — then a toast is a harmless no-op.
      // «Restaurados: 2 servicios y 1 acción», or «Restaurados 1 de 2
      // servicios y 1 de 1 acción» as an error when not everything came back.
      // Each kind is [done, total, singular, plural].
      const report = (
        counts: Array<[number, number, string, string]>,
        [one, many]: [string, string],
      ): void => {
        const kinds = counts.filter(([, total]) => total > 0);
        const done = kinds.reduce((sum, [n]) => sum + n, 0);
        const total = kinds.reduce((sum, [, n]) => sum + n, 0);
        const noun = (n: number, single: string, plural: string): string =>
          n === 1 ? single : plural;
        console.log(
          `[resume] ${many}: ${done}/${total} (reason: ${decision.reason})`,
        );
        if (done === total)
          deps.broadcastToast(
            'ok',
            `${total === 1 ? one : many}: ${kinds
              .map(([n, , single, plural]) => `${n} ${noun(n, single, plural)}`)
              .join(' y ')}`,
          );
        else
          deps.broadcastToast(
            'error',
            `${many} ${kinds
              .map(
                ([n, of, single, plural]) =>
                  `${n} de ${of} ${noun(of, single, plural)}`,
              )
              .join(' y ')}`,
          );
      };
      if (processes.length > 0) {
        const startAll = (ids: readonly string[]): number =>
          ids.filter((id) => {
            const result = processManager.start(id, STARTUP_ORIGIN);
            if (!result.ok)
              console.warn(`[resume] ${id}: ${result.error ?? 'start failed'}`);
            return result.ok;
          }).length;
        report(
          [
            [
              startAll(decision.resume),
              decision.resume.length,
              'servicio',
              'servicios',
            ],
            [
              startAll(decision.actions),
              decision.actions.length,
              'acción',
              'acciones',
            ],
          ],
          ['Restaurado', 'Restaurados'],
        );
      }
      if (decision.workflows.length === 0) return;
      // A workflow runs again from its start, as at boot (no manual confirm),
      // and counts once its run succeeded: reported apart, when all settle.
      let succeeded = 0;
      const runs = decision.workflows.map(async (id) => {
        const res = await workflowRunner.run(id, 'startup');
        if (res.ok) succeeded++;
        else console.warn(`[resume] ${id}: ${res.error ?? 'run failed'}`);
      });
      void Promise.all(runs).then(() =>
        report(
          [[succeeded, decision.workflows.length, 'workflow', 'workflows']],
          ['Relanzado', 'Relanzados'],
        ),
      );
    },

    startGroupAutoStartCommands,

    onWorkflowBlockComplete({ workflowId, blockId, runId }): void {
      const active = activeAutoStartRelease;
      if (!active) {
        // A run already going before the boot release exists (one resumed
        // after an update): kept, in case the boot run adopts that run.
        if (bootStarted) return;
        const known = earlyCompleted.get(workflowId);
        // A newer run's blocks replace an older run's: only the run still
        // going at boot can be the one adopted.
        const blocks =
          known && known.runId === runId ? known.blocks : new Set<string>();
        earlyCompleted.set(workflowId, { runId, blocks: blocks.add(blockId) });
        return;
      }
      if (active.workflowId !== workflowId) return;
      active.completed.add(blockId);
      releaseCompleted(active);
    },

    /**
     * During a boot auto-start run, a more informative toast naming the
     * withheld groups follows right after `run()` resolves, so the generic one
     * would only duplicate it. A manual (non-boot) run, or a boot run that
     * withholds nothing, has no other message coming.
     */
    shouldShowGenericFailureToast(): boolean {
      const active = activeAutoStartRelease;
      return shouldShowGenericFailureToast({
        isBootRun: active !== null,
        withheldCount: active
          ? withheldGroupIds(active.plan, active.completed).length
          : 0,
      });
    },

    async autoStartAllMarkedCommands(): Promise<void> {
      bootStarted = true;
      // Only run pre-scripts when DevBar was launched by the OS at login — not
      // on every manual app restart. This protects the user from re-running
      // expensive `make setup` style scripts every time they reopen DevBar.
      const openedAtLogin = deps.forceLogin || deps.wasOpenedAtLogin();
      const workflow = startupWorkflow(configStore.listWorkflows());
      const pipeline = workflow?.graph ?? { blocks: [], edges: [] };
      const shouldRunPipeline =
        workflow !== null &&
        shouldAutoRunPipeline({
          wasOpenedAtLogin: openedAtLogin,
          startupEnabled: workflow.enabled,
          scriptCount: runnableScriptCount(pipeline),
        });

      // Deliberately computed AFTER the startup workflow decision above, and
      // NOT used to gate it: a workflow with real blocks must run at login
      // even when no group has an autoStart command at all.
      const eligibleGroups = filterAutoStartEligibleGroups(
        configStore.listGroups(),
      );

      if (!workflow || !shouldRunPipeline) {
        for (const group of eligibleGroups) startGroupAutoStartCommands(group);
        return;
      }

      const groupsById = new Map(
        eligibleGroups.map((group) => [group.id, group]),
      );
      const plan = planAutoStartRelease({
        pipeline,
        eligibleGroupIds: eligibleGroups.map((group) => group.id),
        // Group.waitForPipeline (default true): a group whose own blocks
        // already succeeded can still get broken by another, unrelated group's
        // block (e.g. a second `make setup` restarting Docker) — so by default
        // every eligible group waits for the whole pipeline instead of
        // releasing early.
        waitingGroupIds: eligibleGroups
          .filter((group) => group.waitForPipeline)
          .map((group) => group.id),
        workflows: configStore.listWorkflows(),
      });
      for (const groupId of plan.immediate) {
        const group = groupsById.get(groupId);
        if (group) startGroupAutoStartCommands(group);
      }

      const release = {
        workflowId: workflow.id,
        plan,
        groupsById,
        completed: new Set<string>(),
        started: new Set<string>(),
      };
      activeAutoStartRelease = release;
      try {
        // Capture the run already in flight BEFORE starting one: after
        // `run()`, `current()` answers the fresh run instead, and a run that
        // was going (resumed, or a manual ▶▶) is the one to adopt. Not after
        // the await either, which loses a manual run that finished in that
        // window, leaving the synthetic `already_running` result — which
        // reports a cancellation as a failure and loses the real run's
        // `aggregatorId`.
        const inFlight = workflowRunner.current(workflow.id);
        const attempt = workflowRunner.run(workflow.id, 'startup');
        // Adopting a run that was already going: the blocks it finished
        // before this release existed count too. Otherwise they belonged to
        // a run that is over, and count for nothing.
        const early = earlyCompleted.get(workflow.id);
        earlyCompleted.clear();
        // Only the very run adopted: blocks of an earlier one count for none.
        const adopted = workflowRunner.runState(workflow.id);
        if (
          inFlight &&
          early &&
          adopted?.status === 'running' &&
          adopted.runId === early.runId
        ) {
          for (const blockId of early.blocks) release.completed.add(blockId);
          releaseCompleted(release);
        }
        let res = await attempt;
        if (!res.ok && res.error === 'already_running' && inFlight) {
          // A manual run (e.g. the tray ▶▶) was already in flight when boot
          // auto-start fired. Adopt ITS result instead of reporting a spurious
          // failure: the release stays set for the whole wait, so that run's
          // `onBlockComplete` still releases this boot plan's groups.
          res = await inFlight;
        }
        if (!res.ok) {
          reportWithheldGroups(
            withheldGroupIds(plan, release.completed),
            groupsById,
            res.aggregatorId ?? null,
            res.cancelled ? 'cancelled' : 'failure',
          );
        }
      } finally {
        activeAutoStartRelease = null;
      }
    },
  };
}
