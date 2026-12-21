import type { PipelineNodeRef, Workflow } from '../../../domain-types.js';
import {
  DEFAULT_COMMAND_READY_TIMEOUT_SECS,
  PIPELINE_TRIGGER,
} from '../../../pipeline-graph.js';
import type { GraphInput, NodeInput, TriggerInput } from './config-schemas.js';
import {
  findAction,
  findCommand,
  findGroup,
  findPreScript,
  findWorkflow,
  type ToolContext,
} from './tool-kit.js';

/** Canvas spacing for blocks placed without coordinates. */
const COLUMN = 240;
const ROW = 120;

function nodeFrom(ctx: ToolContext, ref: NodeInput): PipelineNodeRef {
  if (ref.kind === 'workflow')
    return { kind: 'workflow', workflowId: findWorkflow(ctx, ref.workflow).id };
  const group = findGroup(ctx, ref.group);
  if (ref.kind === 'action')
    return {
      kind: 'action',
      groupId: group.id,
      actionId: findAction(group, ref.action).id,
    };
  if (ref.kind === 'command')
    return {
      kind: 'command',
      groupId: group.id,
      commandId: findCommand(group, ref.command).id,
      op: ref.op,
      ready: ref.ready
        ? ref.ready.on === 'port'
          ? { on: 'port', port: ref.ready.port ?? null }
          : ref.ready
        : { on: 'port', port: null },
      readyTimeoutSecs:
        ref.readyTimeoutSecs === undefined
          ? DEFAULT_COMMAND_READY_TIMEOUT_SECS
          : ref.readyTimeoutSecs,
      afterRun: ref.afterRun ?? 'keep',
    };
  return { groupId: group.id, scriptId: findPreScript(group, ref.script).id };
}

/** Names → ids, and a position for every block that has none. */
export function graphFrom(
  ctx: ToolContext,
  graph: GraphInput,
): Workflow['graph'] {
  return {
    blocks: graph.blocks.map((block, index) => ({
      id: block.id,
      scripts: block.scripts.map((ref) => nodeFrom(ctx, ref)),
      requireAll: block.requireAll ?? true,
      x: block.x ?? COLUMN * (index + 1),
      y: block.y ?? ROW,
    })),
    edges: graph.edges.map((edge) => ({
      from: edge.from === 'trigger' ? PIPELINE_TRIGGER : edge.from,
      to: edge.to,
    })),
  };
}

export function triggerFrom(trigger: TriggerInput): Workflow['trigger'] {
  if (trigger.kind === 'startup') return { kind: 'startup' };
  if (trigger.kind === 'manual')
    return { kind: 'manual', confirm: trigger.confirm ?? false };
  return {
    kind: 'schedule',
    schedule: {
      rules: trigger.schedule.rules ?? [],
      interval: trigger.schedule.interval
        ? {
            ...trigger.schedule.interval,
            window: trigger.schedule.interval.window ?? null,
            days: trigger.schedule.interval.days ?? [],
          }
        : null,
    },
  };
}
