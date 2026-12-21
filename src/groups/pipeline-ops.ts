/**
 * Pure surgery over the global pre-script pipeline and over any id-ordered
 * CRUD list. No normalization, no persistence: each function takes
 * the current arrays and returns the next ones.
 */
import type { Group, Pipeline, PipelineNodeRef } from '../domain-types.js';
import {
  isActionRef,
  isCommandRef,
  isWorkflowRef,
  pruneRefs,
} from '../pipeline-graph.js';

/**
 * Whether a node's command, action or script still exists in its group. A
 * workflow node belongs to no group: the workflow list answers for it
 * (`pruneWorkflowRefs` in src/workflows.ts).
 */
export function groupRefResolver(
  groups: readonly Group[],
): (ref: PipelineNodeRef) => boolean {
  const byId = new Map(groups.map((group) => [group.id, group]));
  return (ref) => {
    if (isWorkflowRef(ref)) return true;
    const group = byId.get(ref.groupId);
    if (!group) return false;
    if (isActionRef(ref))
      return group.actions.some((action) => action.id === ref.actionId);
    if (isCommandRef(ref))
      return group.commands.some((command) => command.id === ref.commandId);
    return group.preScripts.some((script) => script.id === ref.scriptId);
  };
}

/**
 * Referential-integrity pass for a workflow graph: drops any node whose
 * group, script, action or command no longer exists. Called by the persist
 * helper on every write, not bolted onto individual delete call sites, so
 * every future write path gets it for free (D5).
 *
 * A block that becomes empty is removed and its sources are wired straight
 * to its targets (`pruneRefs`), so deleting a script never silently stops
 * the blocks after it from running.
 */
export function prunePipelineRefs(
  pipeline: Pipeline,
  groups: readonly Group[],
): Pipeline {
  return pruneRefs(pipeline, groupRefResolver(groups));
}

/**
 * Reorders `items` to match `orderedIds`: known ids come first, in that
 * exact order (a repeated id only counts once); any item whose id is not in
 * `orderedIds` is appended afterward, in its original relative order.
 * Shared by every id-ordered CRUD list in `config-store.ts` — groups,
 * commands, actions, pre-steps, and pre-scripts all reorder the same way
 * (sdd-verify W3: previously a private helper there, and hand-copied again
 * inside a test file since `config-store.ts` cannot be imported under
 * Vitest; now real and imported by both).
 */
export function reorderByIds<T extends { id: string }>(
  items: readonly T[],
  orderedIds: readonly string[],
): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const sorted: T[] = [];
  for (const id of orderedIds) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      sorted.push(item);
      seen.add(id);
    }
  }
  for (const item of items) if (!seen.has(item.id)) sorted.push(item);
  return sorted;
}
