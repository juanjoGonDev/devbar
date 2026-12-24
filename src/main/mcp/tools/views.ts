import { z } from 'zod';
import {
  makeActionId,
  makeCommandId,
  makePreScriptId,
} from '../../../compound-id.js';
import { lifecycleOf } from '../../../command-lifecycle.js';
import type {
  Action,
  Command,
  CommandLifecycle,
  ConfirmConfig,
  Group,
  LogEntry,
  Pipeline,
  PipelineNodeRef,
  PreScript,
  Workflow,
} from '../../../domain-types.js';
import {
  isActionRef,
  isCommandRef,
  isWorkflowRef,
} from '../../../pipeline-graph.js';
import type { GroupState } from '../../../ipc-contract.js';
import { findGroup, ToolError, type ToolContext } from './tool-kit.js';

/**
 * How DevBar's state looks to an assistant: groups (env values through the
 * client's redactor), live status, log lines, and the shared log filters.
 */

/** What a view needs to hide secrets: the client's redactor. */
type Redacting = Pick<ToolContext, 'redact'>;
type View = Record<string, unknown>;

const envView = (ctx: Redacting, entries: Group['env']) =>
  ctx.redact.env(entries).map((entry) => ({
    key: entry.key,
    value: entry.value,
    enabled: entry.enabled,
  }));

function lifecycleView(ctx: Redacting, lifecycle: CommandLifecycle): View {
  return {
    persistent: lifecycle.persistent,
    check: lifecycle.check === null ? null : ctx.redact.text(lifecycle.check),
    checkNeedsOutput: lifecycle.checkNeedsOutput,
    stop: lifecycle.stop === null ? null : ctx.redact.text(lifecycle.stop),
  };
}

function confirmView(ctx: Redacting, item: ConfirmConfig): View {
  return {
    confirm: item.confirm,
    confirmSecs: item.confirmSecs,
    confirmOnTimeout: item.confirmOnTimeout,
    confirmReason: ctx.redact.text(item.confirmReason ?? ''),
  };
}

export function commandView(ctx: Redacting, command: Command): View {
  return {
    id: command.id,
    name: command.name,
    icon: command.icon,
    iconColor: command.iconColor,
    command: ctx.redact.text(command.command),
    args: command.args.map((arg) => ctx.redact.text(arg)),
    cwd: command.cwd,
    env: envView(ctx, command.env),
    autoStart: command.autoStart,
    ...confirmView(ctx, command),
    schedule: command.schedule,
    link: command.link ?? { mode: 'auto' },
    terminal: command.terminal ?? 'default',
    lifecycle: lifecycleView(ctx, lifecycleOf(command)),
  };
}

export function actionView(ctx: Redacting, action: Action): View {
  return {
    id: action.id,
    name: action.name,
    icon: action.icon,
    iconColor: action.iconColor,
    command: ctx.redact.text(action.command),
    args: action.args.map((arg) => ctx.redact.text(arg)),
    env: envView(ctx, action.env),
    inheritGroupEnv: action.inheritGroupEnv,
    ...confirmView(ctx, action),
    schedule: action.schedule,
    terminal: action.terminal ?? 'default',
  };
}

export function preScriptView(ctx: Redacting, script: PreScript): View {
  return {
    id: script.id,
    name: script.name,
    command: ctx.redact.text(script.command),
    args: script.args.map((arg) => ctx.redact.text(arg)),
    env: envView(ctx, script.env),
    inheritGroupEnv: script.inheritGroupEnv,
    timeoutMs: script.timeoutMs,
    ...confirmView(ctx, script),
    terminal: script.terminal ?? 'default',
  };
}

export function groupView(ctx: Redacting, group: Group): View {
  return {
    id: group.id,
    name: group.name,
    icon: group.icon,
    iconColor: group.iconColor,
    folder: group.path,
    mode: group.mode,
    hiddenInTray: group.hiddenInTray,
    env: envView(ctx, group.env),
    commands: group.commands.map((command) => commandView(ctx, command)),
    actions: group.actions.map((action) => actionView(ctx, action)),
    preScripts: group.preScripts.map((script) => preScriptView(ctx, script)),
  };
}

export function nodeView(
  groups: readonly Group[],
  workflows: readonly Workflow[],
  ref: PipelineNodeRef,
): View {
  if (isWorkflowRef(ref))
    return {
      kind: 'workflow',
      workflowId: ref.workflowId,
      workflow: workflows.find((w) => w.id === ref.workflowId)?.name ?? null,
    };
  const group = groups.find((g) => g.id === ref.groupId);
  const where = { groupId: ref.groupId, group: group?.name ?? null };
  if (isActionRef(ref))
    return {
      kind: 'action',
      ...where,
      actionId: ref.actionId,
      action: group?.actions.find((a) => a.id === ref.actionId)?.name ?? null,
    };
  if (isCommandRef(ref))
    return {
      kind: 'command',
      ...where,
      commandId: ref.commandId,
      command:
        group?.commands.find((c) => c.id === ref.commandId)?.name ?? null,
      op: ref.op,
      ready: ref.ready,
      readyTimeoutSecs: ref.readyTimeoutSecs,
      afterRun: ref.afterRun,
    };
  return {
    kind: 'script',
    ...where,
    scriptId: ref.scriptId,
    script: group?.preScripts.find((p) => p.id === ref.scriptId)?.name ?? null,
  };
}

export function graphView(
  groups: readonly Group[],
  workflows: readonly Workflow[],
  graph: Pipeline,
): View {
  return {
    blocks: graph.blocks.map((block) => ({
      ...block,
      scripts: block.scripts.map((ref) => nodeView(groups, workflows, ref)),
    })),
    edges: graph.edges,
  };
}

export function visibleStates(
  ctx: ToolContext,
  groupRef?: string,
): GroupState[] {
  const only = groupRef === undefined ? null : findGroup(ctx, groupRef).id;
  return ctx.runtime
    .groupStates()
    .filter((state) => ctx.groupAllowed(state.groupId))
    .filter((state) => only === null || state.groupId === only);
}

/** A last error is a log line, so it goes through the redactor too. */
const redactedError = (ctx: ToolContext, line: string | null): string | null =>
  line === null ? null : ctx.redact.text(line);

export function statusView(ctx: ToolContext, state: GroupState): unknown {
  return {
    id: state.groupId,
    name: state.group.name,
    branch: state.currentBranch,
    health: state.color,
    lastError: redactedError(ctx, state.lastError),
    commands: state.commands.map((command) => {
      const def = state.group.commands.find((c) => c.id === command.commandId);
      return {
        id: command.commandId,
        name: def?.name ?? command.commandId,
        status: command.status,
        startedAt: command.startedAt,
        warnings: command.warnCount,
        errors: command.errorCount,
        lastError: redactedError(ctx, command.lastError),
        ports: command.ports.map((port) => port.port),
      };
    }),
    actions: state.actions.map((action) => {
      const def = state.group.actions.find((a) => a.id === action.actionId);
      return {
        id: action.actionId,
        name: def?.name ?? action.actionId,
        status: action.status,
        lastExitCode: action.lastExitCode,
        lastFinishedAt: action.lastFinishedAt,
      };
    }),
  };
}

/** The process id of a command, action or pre-script named in a group. */
export function processOf(
  group: Group,
  target: string,
): { processId: string; name: string } {
  const command =
    group.commands.find((c) => c.id === target) ??
    group.commands.find((c) => c.name.toLowerCase() === target.toLowerCase());
  if (command)
    return {
      processId: makeCommandId(group.id, command.id),
      name: command.name,
    };
  const action =
    group.actions.find((a) => a.id === target) ??
    group.actions.find((a) => a.name.toLowerCase() === target.toLowerCase());
  if (action)
    return { processId: makeActionId(group.id, action.id), name: action.name };
  const script =
    group.preScripts.find((s) => s.id === target) ??
    group.preScripts.find((s) => s.name.toLowerCase() === target.toLowerCase());
  if (script)
    return {
      processId: makePreScriptId(group.id, script.id),
      name: script.name,
    };
  throw new ToolError(
    `El grupo «${group.name}» no tiene ningún comando, acción ni pre-script «${target}»`,
  );
}

export const since = z
  .union([z.number(), z.string()])
  .optional()
  .describe('Only lines at or after this moment: epoch ms or an ISO date.');

export function sinceMs(value: number | string | undefined): number | null {
  if (value === undefined) return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new ToolError(`Fecha no válida: «${value}»`);
  return ms;
}

export function lineView(ctx: ToolContext, entry: LogEntry): unknown {
  return {
    at: new Date(entry.ts).toISOString(),
    stream: entry.stream,
    level: entry.level,
    line: ctx.redact.text(entry.line),
  };
}

export const level = z
  .enum(['all', 'warn', 'error'])
  .optional()
  .describe('`warn` keeps warnings and errors, `error` only errors.');

export function levelMatches(
  entry: LogEntry,
  wanted: 'all' | 'warn' | 'error' | undefined,
): boolean {
  if (!wanted || wanted === 'all') return true;
  if (wanted === 'error') return entry.level === 'error';
  return entry.level === 'warn' || entry.level === 'error';
}

export function runResult(status: string): 'ok' | 'warning' | 'error' {
  if (status === 'success') return 'ok';
  return status === 'warning' ? 'warning' : 'error';
}
