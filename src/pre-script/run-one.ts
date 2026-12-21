/**
 * One node of one workflow block: the collaborator contracts it needs, the
 * per-run handle it mutates, and the single `runOne` call that starts it and
 * settles when it finishes, fails, times out or is declined.
 *
 * Split out of `pre-script-runner.ts` so the block/pipeline scheduling there
 * reads as sequencing, and this one script's lifecycle reads as a lifecycle.
 */
import type {
  ActionNodeRef,
  Group,
  LogEntry,
  PipelineNodeRef,
  PreStepScriptRef,
} from '../domain-types.js';
import {
  isActionRef,
  isCommandRef,
  isWorkflowRef,
} from '../pipeline-graph/node-ref.js';
import { makeActionId, makePreScriptId } from '../compound-id.js';
import { formatUptime } from '../format-uptime.js';
import type { RunOrigin } from '../run-origin.js';
import { safeRegex, stripAnsi } from '../process/log-filters.js';
import {
  skipBrokenRef,
  type OneResult,
  type RunHandle,
  type RunOneDeps,
} from './node-contract.js';
import { runCommandNode } from './run-command.js';
import { runWorkflowNode } from './run-workflow.js';

export type {
  ConfigStoreLike,
  OneResult,
  PreScriptProcessManager,
  RunHandle,
  RunOneDeps,
  WorkflowCall,
} from './node-contract.js';

interface ExitingTarget {
  pid: string;
  group: Group;
  confirm: boolean;
  timeoutMs: number | null;
  ask: (origin: RunOrigin) => Promise<boolean>;
}

/**
 * What makes a clean exit a warning: the owning group's warn patterns. A
 * pre-script has no pattern of its own, so these are its group's commands'
 * `warnRegex` — the same ones that tint the group in the tray.
 */
function warnMatchers(group: Group): RegExp[] {
  return [
    ...new Set(group.commands.map((command) => command.warnRegex)),
  ].flatMap((source) => {
    const regex = safeRegex(source);
    return regex ? [regex] : [];
  });
}

function scriptTarget(
  ref: PreStepScriptRef,
  deps: RunOneDeps,
): ExitingTarget | null {
  const group = deps.configStore.getGroup(ref.groupId);
  const script = group?.preScripts.find(
    (candidate) => candidate.id === ref.scriptId,
  );
  if (!group || !script) return null;
  return {
    pid: makePreScriptId(ref.groupId, script.id),
    group,
    confirm: script.confirm,
    timeoutMs: script.timeoutMs,
    ask: (origin) =>
      deps.confirmScript
        ? deps.confirmScript(script, group, ref.groupId, origin)
        : Promise.resolve(false),
  };
}

function actionTarget(
  ref: ActionNodeRef,
  deps: RunOneDeps,
): ExitingTarget | null {
  const group = deps.configStore.getGroup(ref.groupId);
  const action = group?.actions.find(
    (candidate) => candidate.id === ref.actionId,
  );
  if (!group || !action) return null;
  return {
    pid: makeActionId(ref.groupId, action.id),
    group,
    confirm: action.confirm,
    timeoutMs: null,
    ask: (origin) =>
      deps.confirmTarget
        ? deps.confirmTarget(action, group, origin)
        : Promise.resolve(false),
  };
}

/**
 * Resolves `ref` against its OWN group for every run-time concern (script
 * definition, cwd, env) — never the block's or the pipeline's — since a
 * block can mix refs from different groups. An unresolvable ref (a
 * dangling reference the write-time prune could not catch, e.g. hand-
 * edited JSON) is skipped with a warning rather than failing the block: a
 * leftover ref must not deadlock boot auto-start (D6).
 */
export function runOne(
  ref: PipelineNodeRef,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  if (isWorkflowRef(ref)) return runWorkflowNode(ref, handle, deps);
  if (isCommandRef(ref)) return runCommandNode(ref, handle, deps);
  const target = isActionRef(ref)
    ? actionTarget(ref, deps)
    : scriptTarget(ref, deps);
  if (!target)
    return Promise.resolve(
      skipBrokenRef(
        handle,
        deps,
        isActionRef(ref) ? 'grupo o acción' : 'grupo o script',
      ),
    );
  return runExiting(target, handle, deps);
}

async function runExiting(
  target: ExitingTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const { processManager, pushScriptLog } = deps;
  const { pid, group } = target;
  /** Turned away before it started: said in its own log, and in the result. */
  const refuse = (
    reason: string,
    level: 'error' | null,
    result: Pick<OneResult, 'error' | 'cancelled'>,
  ): OneResult => {
    pushScriptLog(pid, `── ${reason} ──`, level);
    return { ok: false, code: -1, ...result, reason };
  };
  const groupPath = group.path.trim();
  if (!groupPath) {
    // An ordinary per-script failure, not a whole-pipeline abort: siblings
    // already spawned in the same parallel block still complete.
    return refuse('Sin ruta configurada en su grupo', 'error', {
      error: 'no_group_path',
    });
  }
  if (target.confirm) {
    const confirmed = await target.ask(handle.origin);
    if (!confirmed)
      return refuse('Cancelado por el usuario', null, {
        error: 'confirm_declined',
        cancelled: true,
      });
  }
  if (deps.shouldAbort?.() === true)
    return refuse('Cancelado', null, { error: 'aborted', cancelled: true });
  // Still stopping counts too: its earlier run has not let go yet.
  const status = processManager.getState?.(pid).status;
  if (status === 'running' || status === 'stopping')
    return refuse(
      status === 'stopping'
        ? 'Todavía se está deteniendo'
        : 'Ya se está ejecutando (¿en otro workflow?)',
      'error',
      { error: 'already_running' },
    );
  handle.childPids.add(pid);
  const matchers = warnMatchers(group);
  let warned = false;
  const logListener = ({
    id,
    entry,
  }: {
    id: string;
    entry: LogEntry;
  }): void => {
    if (id !== pid) return;
    if (
      !warned &&
      entry.stream !== 'sys' &&
      matchers.some((regex) => regex.test(stripAnsi(entry.line)))
    )
      warned = true;
  };
  processManager.on('log', logListener);
  return new Promise<OneResult>((resolve) => {
    let timeoutToken: NodeJS.Timeout | null = null;
    const scriptStartedAt = Date.now();
    const handler = ({
      processId,
      code,
    }: {
      processId: string;
      code: number | null;
    }): void => {
      if (processId !== pid) return;
      if (timeoutToken) {
        clearTimeout(timeoutToken);
        timeoutToken = null;
      }
      processManager.removeListener('action:done', handler);
      handle.childPids.delete(pid);
      const elapsed = formatUptime(Date.now() - scriptStartedAt),
        ok = code === 0;
      if (!handle._timedOutScripts.has(pid))
        pushScriptLog(
          pid,
          ok
            ? `── Finalizado correctamente (${elapsed}) ──`
            : `── Ha fallado (salida ${code}, ${elapsed}) ──`,
          ok ? null : 'error',
        );
      processManager.removeListener('log', logListener);
      resolve({ ok, code, warned: ok && warned });
    };
    processManager.on('action:done', handler);
    const { timeoutMs } = target;
    if (timeoutMs) {
      timeoutToken = setTimeout(() => {
        pushScriptLog(
          pid,
          `── Ha excedido el tiempo límite (${formatUptime(Date.now() - scriptStartedAt)}) ──`,
          'error',
        );
        handle._timedOutScripts.add(pid);
        void processManager.stop(pid);
      }, timeoutMs);
    }
    deps.onStarted?.();
    const result = processManager.start(pid, handle.origin);
    // start() empties the script's buffer only once it spawned. One that
    // failed returned before that, and the previous run's lines would read as
    // this run's above its error. ("Already running" is ok: its live log stays.)
    if (!result.ok) processManager.clearLogs?.(pid);
    // After start(), which empties the script's buffer for the new run: a
    // line written before it was gone from the very log that shows the run.
    pushScriptLog(pid, `── Directorio: ${groupPath} ──`);
    if (!result.ok) {
      if (timeoutToken) {
        clearTimeout(timeoutToken);
        timeoutToken = null;
      }
      processManager.removeListener('action:done', handler);
      processManager.removeListener('log', logListener);
      handle.childPids.delete(pid);
      pushScriptLog(
        pid,
        `── No ha podido arrancar: ${result.error ?? 'error desconocido'} ──`,
        'error',
      );
      resolve({ ok: false, code: -1, error: result.error });
    }
  });
}
