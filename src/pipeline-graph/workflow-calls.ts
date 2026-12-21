import type { Pipeline, Workflow } from '../domain-types.js';
import { isWorkflowRef } from './node-ref.js';

interface CallSource {
  id: string;
  graph: Pipeline;
}
export function calledWorkflowIds(graph: Pipeline): string[] {
  const ids = graph.blocks.flatMap((block) =>
    block.scripts.filter(isWorkflowRef).map((ref) => ref.workflowId),
  );
  return [...new Set(ids)];
}

function callMap(workflows: readonly CallSource[]): Map<string, string[]> {
  return new Map(workflows.map((w) => [w.id, calledWorkflowIds(w.graph)]));
}
function pathBetween(
  calls: ReadonlyMap<string, readonly string[]>,
  from: string,
  to: string,
): string[] | null {
  const seen = new Set<string>();
  const walk = (id: string): string[] | null => {
    if (id === to) return [id];
    if (seen.has(id)) return null;
    seen.add(id);
    for (const next of calls.get(id) ?? []) {
      const rest = walk(next);
      if (rest) return [id, ...rest];
    }
    return null;
  };
  return walk(from);
}
export function workflowCallCycle(
  workflows: readonly CallSource[],
  callerId: string,
  calleeId: string,
): string[] | null {
  const back = pathBetween(callMap(workflows), calleeId, callerId);
  return back ? [callerId, ...back] : null;
}
export function findWorkflowCycle(
  workflows: readonly CallSource[],
  candidate: CallSource,
): string[] | null {
  const list = [...workflows.filter((w) => w.id !== candidate.id), candidate];
  const calls = callMap(list);
  for (const calleeId of calls.get(candidate.id) ?? []) {
    const back = pathBetween(calls, calleeId, candidate.id);
    if (back) return [candidate.id, ...back];
  }
  return null;
}
export function describeWorkflowCycle(
  cycle: readonly string[],
  workflows: readonly Pick<Workflow, 'id' | 'name'>[],
): string {
  const names = new Map(workflows.map((w) => [w.id, w.name]));
  return cycle.map((id) => names.get(id) ?? id).join(' → ');
}

export const MAX_WORKFLOW_DEPTH = 8;

export function workflowCallRefusal(
  chain: readonly string[],
  calleeId: string,
  workflows: readonly Pick<Workflow, 'id' | 'name'>[],
): string | null {
  const at = chain.indexOf(calleeId);
  if (at >= 0)
    return `Bucle de workflows: ${describeWorkflowCycle([...chain.slice(at), calleeId], workflows)}`;
  if (chain.length + 1 > MAX_WORKFLOW_DEPTH)
    return 'Demasiados workflows anidados';
  return null;
}

export function workflowWaitRefusal(
  chain: readonly string[],
  calleeId: string,
  waitingOn: ReadonlyMap<string, readonly string[]>,
  workflows: readonly Pick<Workflow, 'id' | 'name'>[],
): string | null {
  for (const [at, id] of chain.entries()) {
    const back = pathBetween(waitingOn, calleeId, id);
    if (back)
      return `Bucle de workflows: ${describeWorkflowCycle([...chain.slice(at), ...back], workflows)}`;
  }
  return null;
}
