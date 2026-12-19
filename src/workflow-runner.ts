import type {
  Action,
  Command,
  Group,
  PreScript,
  Workflow,
  WorkflowRunRecord,
} from './domain-types.js';
import type { WorkflowRunState } from './ipc-contract.js';
import {
  createPreScriptRunner,
  type PreScriptProcessManager,
  type PreScriptRunner,
  type RunResult,
} from './pre-script-runner.js';
import type { WorkflowCall } from './pre-script/run-one.js';
import { makeActionId } from './compound-id.js';
import {
  emptyPipeline,
  isActionRef,
  workflowCallRefusal,
  workflowWaitRefusal,
} from './pipeline-graph.js';
import {
  SCHEDULE_ORIGIN,
  STARTUP_ORIGIN,
  USER_ORIGIN,
  type RunOrigin,
} from './run-origin.js';

/**
 * Every workflow's runs. Each workflow gets its own runner
 * (src/pre-script-runner.ts), created the first time it runs, so there is one
 * active run per workflow while different workflows run concurrently. This
 * layer adds what concerns the LIST: finding the workflow, the manual
 * confirmation, run ids unique across workflows, the persisted last run, and
 * the run-state pushes stamped with the workflow they belong to.
 */

/** What started a run: a manual or chained one asks for confirmation. */
type WorkflowRunCause = 'manual' | 'startup' | 'schedule' | 'chained';

interface WorkflowRunOptions {
  chain?: readonly string[];
}

interface ChainedRun {
  result: Promise<RunResult>;
  waiters: number;
  cancel: () => boolean;
}

interface WorkflowBlockCompleteEvent {
  workflowId: string;
  blockId: string;
  runId: number;
}

export interface WorkflowRunnerDeps {
  processManager: PreScriptProcessManager;
  configStore: {
    getGroup(groupId: string): Group | null;
    listWorkflows(): Workflow[];
    recordWorkflowRun(workflowId: string, run: WorkflowRunRecord): void;
  };
  /** Something about a run changed: the workflow list must be re-sent. */
  broadcastUpdate: () => void;
  /** The changed run, for `workflows:runState`. */
  onRunState: (state: WorkflowRunState) => void;
  onBlockComplete?: (event: WorkflowBlockCompleteEvent) => void;
  onError?: (
    workflow: Workflow,
    error: string,
    context: { runId?: number; failedScripts?: number },
  ) => void;
  onSuccess?: (
    workflow: Workflow,
    context: { runId: number; scriptCount: number; warned: boolean },
  ) => void;
  /** Asks the user before a manual run of a workflow with `confirm`. */
  confirmWorkflow?: (
    workflow: Workflow,
    origin: RunOrigin,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  confirmScript?: (
    script: PreScript,
    group: Group | null,
    groupId: string,
    origin: RunOrigin,
  ) => Promise<boolean>;
  cancelConfirm?: () => void;
  confirmTarget?: (
    target: Action | Command,
    group: Group,
    origin: RunOrigin,
  ) => Promise<boolean>;
  portsOf?: (processId: string) => readonly { port: number }[];
  portOpen?: (port: number) => Promise<boolean>;
}

export interface WorkflowRunner {
  run(
    workflowId: string,
    cause?: WorkflowRunCause,
    origin?: RunOrigin,
    options?: WorkflowRunOptions,
  ): Promise<RunResult>;
  stop(workflowId: string): { ok: boolean; error?: string | undefined };
  retryFrom(workflowId: string, blockId: string): Promise<RunResult>;
  /** The latest run of every workflow that still exists. */
  runStates(): WorkflowRunState[];
  runState(workflowId: string): WorkflowRunState | null;
  isRunning(workflowId: string): boolean;
  anyRunning(): boolean;
  /** The workflow as configured now, or null when it no longer exists. */
  workflow(workflowId: string): Workflow | null;
  cancelAll(): void;
  /** DevBar is quitting: no run starts from now on. */
  shutdown(): void;
  /** The in-flight run of `workflowId`, to adopt instead of competing. */
  current(workflowId: string): Promise<RunResult> | null;
  heldProcessIds(workflowIds?: ReadonlySet<string>): string[];
}

const CAUSE_ORIGINS: Record<WorkflowRunCause, RunOrigin> = {
  manual: USER_ORIGIN,
  startup: STARTUP_ORIGIN,
  schedule: SCHEDULE_ORIGIN,
  chained: USER_ORIGIN,
};

export function createWorkflowRunner(deps: WorkflowRunnerDeps): WorkflowRunner {
  const runners = new Map<string, PreScriptRunner>();
  // Run ids name the narration log (`pre-pipeline:<runId>`), so two
  // workflows started in the same millisecond must still get two.
  let lastRunId = 0;
  const nextRunId = (): number => {
    lastRunId = Math.max(Date.now(), lastRunId + 1);
    return lastRunId;
  };
  let closing = false;
  const CLOSING = { ok: false, error: 'closing' } as const;
  const CANCELLED = { ok: false, error: 'cancelled', cancelled: true } as const;
  const chained = new Map<string, ChainedRun>();
  const waitingOn = new Map<string, string[]>();
  const find = (id: string): Workflow | null =>
    deps.configStore.listWorkflows().find((w) => w.id === id) ?? null;

  function runnerFor(id: string): PreScriptRunner {
    const existing = runners.get(id);
    if (existing) return existing;
    const runner: PreScriptRunner = createPreScriptRunner({
      processManager: deps.processManager,
      configStore: {
        getGroup: (groupId) => deps.configStore.getGroup(groupId),
        getPipeline: () => find(id)?.graph ?? emptyPipeline(),
      },
      workflowId: id,
      name: () => find(id)?.name ?? '',
      nextRunId,
      broadcastUpdate: () => {
        const state = runner.getSnapshot();
        if (state) deps.onRunState(state);
        deps.broadcastUpdate();
      },
      onBlockComplete: ({ blockId, runId }) =>
        deps.onBlockComplete?.({ workflowId: id, blockId, runId }),
      onError: (error, context) => {
        const workflow = find(id);
        if (workflow) deps.onError?.(workflow, error, context);
      },
      onSuccess: (context) => {
        const workflow = find(id);
        if (workflow) deps.onSuccess?.(workflow, context);
      },
      onFinish: (state) => {
        const finishedAt = state.finishedAt ?? Date.now();
        if (state.status === 'running') return;
        deps.configStore.recordWorkflowRun(id, {
          startedAt: state.startedAt,
          finishedAt,
          durationMs: finishedAt - state.startedAt,
          result: state.status,
        });
      },
      confirmScript: deps.confirmScript,
      cancelConfirm: deps.cancelConfirm,
      confirmTarget: deps.confirmTarget,
      portsOf: deps.portsOf,
      portOpen: deps.portOpen,
      callWorkflow: (calleeId, chain, origin) =>
        callWorkflow(calleeId, chain, origin),
    });
    runners.set(id, runner);
    return runner;
  }

  function callWorkflow(
    calleeId: string,
    chain: readonly string[],
    origin: RunOrigin,
  ): WorkflowCall {
    const workflows = deps.configStore.listWorkflows();
    const refusal = workflowCallRefusal(chain, calleeId, workflows);
    if (refusal) return { ok: false, reason: refusal };
    const callee = find(calleeId);
    if (!callee) return { ok: false, reason: 'not_found', missing: true };
    if (closing) return { ok: false, reason: 'DevBar se está cerrando' };
    const runner = runnerFor(calleeId);
    const shared = chained.get(calleeId) ?? null;
    const inFlight = shared?.result ?? runner.current();
    if (inFlight) {
      const loop = workflowWaitRefusal(chain, calleeId, waitingOn, workflows);
      if (loop) return { ok: false, reason: loop };
      return waitFor(chain, calleeId, callee.name, true, inFlight, shared);
    }
    const entry = startChained(callee, runner, chain, origin);
    chained.set(calleeId, entry);
    void entry.result.then(() => {
      if (chained.get(calleeId) === entry) chained.delete(calleeId);
    });
    return waitFor(chain, calleeId, callee.name, false, entry.result, entry);
  }

  function startChained(
    callee: Workflow,
    runner: PreScriptRunner,
    chain: readonly string[],
    origin: RunOrigin,
  ): ChainedRun {
    let abandoned = false;
    let started = false;
    const asking = new AbortController();
    const { trigger } = callee;
    const start = async (): Promise<RunResult> => {
      if (trigger.kind === 'manual' && trigger.confirm) {
        const confirmed =
          (await deps.confirmWorkflow?.(callee, origin, asking.signal)) ??
          false;
        if (!confirmed || abandoned) return CANCELLED;
        const other = runner.current();
        if (other) return other;
      }
      started = true;
      return run(callee.id, 'chained', origin, {
        chain: [...chain, callee.id],
      });
    };
    const entry: ChainedRun = {
      result: start(),
      waiters: 0,
      cancel: () => {
        abandoned = true;
        if (started) return runner.cancel().ok;
        asking.abort();
        if (chained.get(callee.id) === entry) chained.delete(callee.id);
        return false;
      },
    };
    return entry;
  }

  function waitFor(
    chain: readonly string[],
    calleeId: string,
    name: string,
    adopted: boolean,
    result: Promise<RunResult>,
    entry: ChainedRun | null,
  ): WorkflowCall {
    const callerId = chain.at(-1) ?? '';
    waitingOn.set(callerId, [...(waitingOn.get(callerId) ?? []), calleeId]);
    if (entry) entry.waiters++;
    let waiting = true;
    const release = (): boolean => {
      if (!waiting) return false;
      waiting = false;
      if (entry) entry.waiters--;
      const callees = waitingOn.get(callerId) ?? [];
      callees.splice(callees.indexOf(calleeId), 1);
      if (callees.length === 0) waitingOn.delete(callerId);
      return true;
    };
    void result.then(release);
    return {
      ok: true,
      name,
      adopted,
      result,
      cancel: () => {
        if (!release() || !entry || entry.waiters > 0) return false;
        return entry.cancel();
      },
    };
  }

  async function run(
    workflowId: string,
    cause: WorkflowRunCause = 'manual',
    origin: RunOrigin = CAUSE_ORIGINS[cause],
    options: WorkflowRunOptions = {},
  ): Promise<RunResult> {
    const workflow = find(workflowId);
    if (closing) return CLOSING;
    if (!workflow) return { ok: false, error: 'not_found' };
    const runner = runnerFor(workflowId);
    if (runner.isRunning()) return { ok: false, error: 'already_running' };
    const { trigger } = workflow;
    if (cause === 'manual' && trigger.kind === 'manual' && trigger.confirm) {
      const confirmed = deps.confirmWorkflow
        ? await deps.confirmWorkflow(workflow, origin)
        : false;
      if (!confirmed) return CANCELLED;
    }
    // The quit may have begun while it asked.
    return closing ? CLOSING : runner.run({ ...options, origin });
  }

  const live = (): [string, PreScriptRunner][] => {
    const ids = new Set(deps.configStore.listWorkflows().map((w) => w.id));
    return [...runners].filter(([id]) => ids.has(id));
  };

  return {
    run,
    stop: (id) =>
      runners.get(id)?.cancel() ?? { ok: false, error: 'not_running' },
    retryFrom: (id, blockId) =>
      closing
        ? Promise.resolve(CLOSING)
        : find(id)
          ? runnerFor(id).retryFrom(blockId)
          : Promise.resolve({ ok: false, error: 'not_found' }),
    runStates: () =>
      live().flatMap(([, runner]) => {
        const state = runner.getSnapshot();
        return state ? [state] : [];
      }),
    runState: (id) => runners.get(id)?.getSnapshot() ?? null,
    isRunning: (id) => runners.get(id)?.isRunning() ?? false,
    anyRunning: () => [...runners.values()].some((r) => r.isRunning()),
    workflow: (id) =>
      deps.configStore.listWorkflows().find((w) => w.id === id) ?? null,
    cancelAll: () => {
      for (const runner of runners.values())
        if (runner.isRunning()) runner.cancel();
    },
    current: (id) => runners.get(id)?.current() ?? null,
    heldProcessIds: (workflowIds) =>
      live().flatMap(([id, runner]) => {
        if (workflowIds && !workflowIds.has(id)) return [];
        const state = runner.getSnapshot();
        if (state?.status !== 'running') return [];
        return [
          ...state.scripts.flatMap((node) =>
            isActionRef(node) && node.status === 'running'
              ? [makeActionId(node.groupId, node.actionId)]
              : [],
          ),
          ...runner.commandsToStop(),
        ];
      }),
    shutdown: () => {
      closing = true;
    },
  };
}
