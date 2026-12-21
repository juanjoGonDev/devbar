import type { PipelineNodeRef } from '../domain-types.js';
import { makeActionId, makePreScriptId } from '../compound-id.js';
import {
  isActionRef,
  isScriptRef,
  pipelineRefKey,
} from '../pipeline-graph/node-ref.js';
import type { RunOrigin } from '../run-origin.js';
import type { PushSysLog, RunOneDeps } from './node-contract.js';
import type { LiveRun } from './run-state.js';

export type NodeRuntime = Pick<
  RunOneDeps,
  'confirmTarget' | 'portsOf' | 'portOpen' | 'callWorkflow'
>;

type Stop = (
  processId: string,
  signal?: AbortSignal,
  origin?: RunOrigin,
) => Promise<unknown>;

function exitingProcessId(ref: PipelineNodeRef): string | null {
  if (isScriptRef(ref)) return makePreScriptId(ref.groupId, ref.scriptId);
  if (isActionRef(ref)) return makeActionId(ref.groupId, ref.actionId);
  return null;
}

export function nodeHooks(
  run: LiveRun,
  key: string,
  runtime: NodeRuntime,
): Pick<
  RunOneDeps,
  keyof NodeRuntime | 'chain' | 'onAbort' | 'onCommandStarted'
> {
  return {
    confirmTarget: runtime.confirmTarget,
    portsOf: runtime.portsOf,
    portOpen: runtime.portOpen,
    callWorkflow: runtime.callWorkflow,
    chain: run.chain,
    onAbort: (abort) => run.aborts.set(key, abort),
    onCommandStarted: (pid, afterRun) => {
      if (afterRun === 'stopIfStartedHere') run.stopAtEnd.add(pid);
    },
  };
}

export function abandonNode(
  run: LiveRun,
  ref: PipelineNodeRef,
  stop: Stop,
): void {
  const pid = exitingProcessId(ref);
  if (pid) void stop(pid);
  else run.aborts.get(pipelineRefKey(ref))?.();
}

export async function stopCommandsStartedHere(
  run: LiveRun,
  stop: Stop,
  log: PushSysLog,
): Promise<void> {
  const pids = [...run.stopAtEnd];
  run.stopAtEnd.clear();
  log(
    run.handle.aggregatorId,
    `── Deteniendo ${pids.length === 1 ? 'el comando arrancado' : `${pids.length} comandos arrancados`} por este workflow ──`,
  );
  const asking = new AbortController();
  run.aborts.set('stop-at-end', () => asking.abort());
  await Promise.all(
    pids.map((pid) => stop(pid, asking.signal, run.handle.origin)),
  );
  run.aborts.delete('stop-at-end');
}
