import type { PipelineNodeRef } from '../../domain-types.js';
import {
  isActionRef,
  isCommandRef,
  isScriptRef,
  isWorkflowRef,
  refGroupId,
} from '../../pipeline-graph.js';
import type { UndoSlice } from './config-changes.js';

export function runs(
  slice: Exclude<UndoSlice, { kind: 'all' }>,
  ref: PipelineNodeRef,
): boolean {
  switch (slice.kind) {
    case 'workflow':
      return isWorkflowRef(ref) && ref.workflowId === slice.id;
    case 'group':
      return refGroupId(ref) === slice.groupId;
    case 'prescript':
      return (
        isScriptRef(ref) &&
        ref.groupId === slice.groupId &&
        ref.scriptId === slice.id
      );
    case 'command':
      return (
        isCommandRef(ref) &&
        ref.groupId === slice.groupId &&
        ref.commandId === slice.id
      );
    case 'action':
      return (
        isActionRef(ref) &&
        ref.groupId === slice.groupId &&
        ref.actionId === slice.id
      );
  }
}
