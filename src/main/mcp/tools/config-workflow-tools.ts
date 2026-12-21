import { z } from 'zod';
import type {
  Group,
  PipelineNodeRef,
  Workflow,
} from '../../../domain-types.js';
import { calledWorkflowIds } from '../../../pipeline-graph.js';
import { groupRefResolver } from '../../../groups/pipeline-ops.js';
import { validateWorkflow } from '../../../workflows.js';
import { validateImportedConfig } from '../../../config-io.js';
import {
  diffEntity,
  nodeNamer,
  visible,
  workflowFields,
  type EntityDiff,
} from '../config-diff.js';
import { importDiff } from '../import-diff.js';
import { graphFrom, triggerFrom } from './workflow-input.js';
import {
  applyChange,
  given,
  handlerError,
  temporaryRequest,
} from './config-apply.js';
import {
  reason,
  TEMPORARY_INPUT,
  WORKFLOW_INPUT,
  type GraphInput,
  type TriggerInput,
} from './config-schemas.js';
import {
  defineTool,
  findWorkflow,
  ToolError,
  workflowAllowed,
  type ToolContext,
  type ToolDef,
} from './tool-kit.js';

/**
 * The `config` scope for workflows and the configuration as a whole:
 * create, update and delete workflows (trigger, graph, «Todos OK»), export,
 * import (replace everything) and undo the client's latest change.
 */

const DESTRUCTIVE = { destructiveHint: true, openWorldHint: false } as const;
const WRITES = { destructiveHint: false, openWorldHint: false } as const;

function scriptNamer(ctx: ToolContext): (ref: PipelineNodeRef) => string {
  return nodeNamer(
    ctx.runtime.listGroups(),
    ctx.runtime.workflowEntries().map((entry) => entry.workflow),
  );
}

function validated(ctx: ToolContext, raw: unknown): Workflow {
  const others = ctx.runtime.workflowEntries().map((entry) => entry.workflow);
  const result = validateWorkflow(raw, {
    others,
    resolves: groupRefResolver(ctx.runtime.listGroups()),
    workflowExists: (id) => others.some((workflow) => workflow.id === id),
  });
  if (!result.ok) throw new ToolError(result.error);
  return result.workflow;
}

function workflowRaw(
  ctx: ToolContext,
  args: Record<string, unknown>,
  before: Workflow | null,
): Record<string, unknown> {
  const fields = given(args, [
    'workflow',
    'reason',
    'trigger',
    'graph',
    ...Object.keys(TEMPORARY_INPUT),
  ]);
  return {
    ...(before ?? {
      trigger: { kind: 'manual', confirm: false },
      graph: { blocks: [], edges: [] },
    }),
    ...fields,
    ...(args.trigger
      ? { trigger: triggerFrom(args.trigger as TriggerInput) }
      : {}),
    ...(args.graph ? { graph: graphFrom(ctx, args.graph as GraphInput) } : {}),
  };
}

function withCallers(
  ctx: ToolContext,
  workflow: Workflow,
  change: EntityDiff,
): EntityDiff {
  const callers = ctx.runtime
    .workflowEntries()
    .map((entry) => entry.workflow)
    .filter((caller) => calledWorkflowIds(caller.graph).includes(workflow.id));
  if (callers.length === 0) return change;
  return {
    ...change,
    changed: [...change.changed, 'workflows que lo llaman'],
    diff: [
      ...change.diff,
      ...callers.map((caller) => ({
        kind: 'del' as const,
        field: 'llamado desde',
        text: `${visible(caller.name)} (se quita ese paso de su grafo)`,
      })),
    ],
  };
}

function saveWorkflow(ctx: ToolContext, workflow: Workflow) {
  return async (): Promise<string | null> => {
    try {
      return handlerError(
        await ctx.changes.port.invoke('workflows:save', { workflow }),
        'No se pudo guardar el workflow',
      );
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
}

/** What a whole-config import would replace, in diff lines. */

export const WORKFLOW_CONFIG_TOOLS: readonly ToolDef[] = [
  defineTool({
    name: 'create_workflow',
    scope: 'config',
    title: 'Create a workflow',
    description:
      'Create a workflow: a graph of blocks with a trigger — manual (default), startup, or schedule. A block holds pre-scripts, actions, commands to start, stop or restart (a start waits until the command is ready: it spawned, listens on a port, printed a matching line or a delay went by) and other workflows to run; several in one block run in parallel. A workflow that would end up running itself, directly or through others, is refused.',
    input: {
      ...WORKFLOW_INPUT,
      name: z.string().min(1).max(200),
      reason,
      ...TEMPORARY_INPUT,
    },
    annotations: WRITES,
    run: (args, ctx) => {
      const after = validated(ctx, workflowRaw(ctx, args, null));
      return applyChange(ctx, {
        title: `${ctx.client.name} quiere crear un workflow`,
        subtitle: `Workflow ${after.name}`,
        target: after.name,
        change: diffEntity(workflowFields(scriptNamer(ctx)), null, after),
        reason: args.reason,
        slice: { kind: 'workflow', id: after.id },
        temporary: temporaryRequest('workflow', args),
        write: saveWorkflow(ctx, after),
        data: () => ({ id: after.id }),
      });
    },
  }),
  defineTool({
    name: 'update_workflow',
    scope: 'config',
    title: 'Update a workflow',
    description:
      'Change a workflow: only the fields given change; `graph` replaces the whole graph (same node kinds as create_workflow). A change that would make it run itself, directly or through other workflows, is refused.',
    input: { workflow: z.string(), ...WORKFLOW_INPUT, reason },
    annotations: WRITES,
    run: (args, ctx) => {
      const before = findWorkflow(ctx, args.workflow);
      const after = validated(ctx, workflowRaw(ctx, args, before));
      return applyChange(ctx, {
        title: `${ctx.client.name} quiere cambiar un workflow`,
        subtitle: `Workflow ${before.name}`,
        target: before.name,
        change: diffEntity(workflowFields(scriptNamer(ctx)), before, after),
        reason: args.reason,
        slice: { kind: 'workflow', id: before.id },
        write: saveWorkflow(ctx, after),
      });
    },
  }),
  defineTool({
    name: 'delete_workflow',
    scope: 'config',
    title: 'Delete a workflow',
    description:
      'Delete a workflow (stopping it first if running). The workflows that call it lose that step. Can be undone, which brings those steps back too.',
    input: { workflow: z.string(), reason },
    annotations: DESTRUCTIVE,
    run: (args, ctx) => {
      const before = findWorkflow(ctx, args.workflow);
      return applyChange(ctx, {
        title: `${ctx.client.name} quiere borrar un workflow`,
        subtitle: `Workflow ${before.name}`,
        target: before.name,
        change: withCallers(
          ctx,
          before,
          diffEntity(workflowFields(scriptNamer(ctx)), before, null),
        ),
        reason: args.reason,
        slice: { kind: 'workflow', id: before.id },
        write: async () =>
          handlerError(
            await ctx.changes.port.invoke('workflows:delete', {
              workflowId: before.id,
            }),
            'No se pudo borrar el workflow',
          ),
      });
    },
  }),
  defineTool({
    name: 'export_config',
    scope: 'config',
    title: 'Export the configuration',
    description:
      'The configuration as a DevBar backup file would hold it (the groups and workflows this client can see), ready for import_config.',
    input: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (_args, ctx) => {
      const exported = ctx.changes.port.exportConfig() as {
        groups: Group[];
        workflows: Workflow[];
      };
      const groups = exported.groups
        .filter((group) => ctx.groupAllowed(group.id))
        .map((group) => ({
          ...group,
          env: ctx.redact.env(group.env),
          commands: group.commands.map((c) => ({
            ...c,
            command: ctx.redact.text(c.command),
            args: c.args.map((arg) => ctx.redact.text(arg)),
            env: ctx.redact.env(c.env),
          })),
          actions: group.actions.map((a) => ({
            ...a,
            command: ctx.redact.text(a.command),
            args: a.args.map((arg) => ctx.redact.text(arg)),
            env: ctx.redact.env(a.env),
          })),
          preScripts: group.preScripts.map((s) => ({
            ...s,
            command: ctx.redact.text(s.command),
            args: s.args.map((arg) => ctx.redact.text(arg)),
            env: ctx.redact.env(s.env),
          })),
        }));
      const workflows = exported.workflows.filter((w) =>
        workflowAllowed(ctx, w),
      );
      return Promise.resolve({
        data: { ...exported, groups, workflows },
        target: 'Configuración',
        summary: `${groups.length} grupos, ${workflows.length} workflows`,
      });
    },
  }),
  defineTool({
    name: 'import_config',
    scope: 'config',
    title: 'Import a configuration',
    description:
      'Replace the WHOLE configuration (every group and workflow) with a DevBar backup (the shape export_config answers). Every service is stopped first. Can be undone.',
    input: {
      config: z.record(z.string(), z.unknown()).describe('A DevBar export.'),
      reason,
    },
    annotations: DESTRUCTIVE,
    run: (args, ctx) => {
      if (ctx.client.groups !== 'all')
        throw new ToolError(
          'Solo un asistente con acceso a todos los grupos puede importar una configuración',
        );
      // Validated here, so the confirmation can show what it would run.
      const parsed = validateImportedConfig(args.config);
      if (!parsed.ok)
        throw new ToolError(`Configuración no válida: ${parsed.error}`);
      return applyChange(ctx, {
        title: `${ctx.client.name} quiere reemplazar toda la configuración`,
        subtitle: 'Importar configuración',
        target: 'Configuración',
        change: importDiff(
          ctx.runtime.listGroups(),
          ctx.runtime.workflowEntries().map((entry) => entry.workflow),
          ctx.changes.port.snapshot().globalSettings.autostart,
          parsed.payload,
        ),
        reason: args.reason,
        slice: { kind: 'all' },
        write: async () => {
          const result = await ctx.changes.port.importConfig(args.config);
          return result.ok ? null : result.error;
        },
      });
    },
  }),
  defineTool({
    name: 'undo_last_change',
    scope: 'config',
    title: 'Undo the last change',
    description:
      "Put back what this client's latest configuration change (that was not undone yet) replaced.",
    input: { reason },
    annotations: DESTRUCTIVE,
    run: async (args, ctx) => {
      const entry = ctx.lastUndo();
      if (!entry?.undoToken)
        throw new ToolError('No hay ningún cambio tuyo que se pueda deshacer');
      const diff = (entry.diff ?? []).map((line) => ({
        ...line,
        kind:
          line.kind === 'add'
            ? ('del' as const)
            : line.kind === 'del'
              ? ('add' as const)
              : line.kind,
      }));
      await ctx.confirmChange({
        title: `${ctx.client.name} quiere deshacer un cambio`,
        subtitle: `${entry.tool} · ${entry.target}`,
        risk: 'executes',
        diff,
        groupId: null,
        reason: args.reason,
      });
      const result = await ctx.changes.restore(entry.undoToken);
      if (!result.ok)
        throw new ToolError(
          result.error ?? 'No se pudo deshacer',
          'error',
          entry.target,
        );
      ctx.retireUndo(entry.id);
      return {
        data: { ok: true, undone: entry.tool, target: entry.target },
        target: entry.target,
        summary: `deshecho ${entry.tool}`,
        diff,
      };
    },
  }),
];
