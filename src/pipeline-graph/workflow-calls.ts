/**
 * Workflows that run other workflows form a call graph across the whole list.
 * Each graph is a DAG on its own, but A → B → A is two valid graphs: this is
 * where that loop is caught, when saving, when reading the store and when the
 * canvas offers a drop.
 *
 * Dependency-free on purpose: the renderer imports it as well as main.
 */
import type { Pipeline, Workflow } from '../domain-types.js';
import { isWorkflowRef } from './node-ref.js';

interface CallSource {
  id: string;
  graph: Pipeline;
}

/** The workflows `graph` calls, each once, in placement order. */
export function calledWorkflowIds(graph: Pipeline): string[] {
  const ids = graph.blocks.flatMap((block) =>
    block.scripts.filter(isWorkflowRef).map((ref) => ref.workflowId),
  );
  return [...new Set(ids)];
}

function callMap(workflows: readonly CallSource[]): Map<string, string[]> {
  return new Map(workflows.map((w) => [w.id, calledWorkflowIds(w.graph)]));
}

/** A path from `from` to `to` in the call graph, both ends included. */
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

/**
 * The loop `callerId` calling `calleeId` would close, as workflow ids from
 * the caller back to itself, or null when the call is safe. Calling itself
 * is the shortest loop.
 */
export function workflowCallCycle(
  workflows: readonly CallSource[],
  callerId: string,
  calleeId: string,
): string[] | null {
  const back = pathBetween(callMap(workflows), calleeId, callerId);
  return back ? [callerId, ...back] : null;
}

/**
 * The first loop in the list once `candidate` replaces (or joins) its
 * namesake, as workflow ids from `candidate` back to itself, or null.
 */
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

/** «Entorno local → Tests e2e → Entorno local», for a refusal. */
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
