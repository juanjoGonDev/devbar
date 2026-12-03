import { z } from 'zod';
import type { BackupRecord } from '../config-changes.js';
import { createRedactor, knownSecrets, NO_REDACTION } from '../redact.js';
import {
  defineTool,
  workflowAllowed,
  type ToolContext,
  type ToolDef,
} from './tool-kit.js';
import { actionView, commandView, groupView, preScriptView } from './views.js';

/**
 * The `read` scope's look back at what DevBar removed by itself of this
 * client's temporary items, as far back as the audit log goes: when, what,
 * why, and its definition from the backup taken just before removing it —
 * secrets hidden as list_groups hides them — so the assistant can create it
 * again (create_* asks the user, as ever). There is no restore tool.
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** Whether this client may still see where it lived. */
function stillVisible(ctx: ToolContext, { slice, snapshot }: BackupRecord) {
  if (slice.kind === 'all') return false;
  if (slice.kind !== 'workflow') return ctx.groupAllowed(slice.groupId);
  const workflow = snapshot.workflows.find((w) => w.id === slice.id);
  return !workflow || workflowAllowed(ctx, workflow);
}

/** Whether this client may see it once its backup is gone: by the group
 *  the entry keeps. A workflow, or an entry older than that, only when it
 *  sees every group. */
function visibleWithoutBackup(ctx: ToolContext, groupId: string | undefined) {
  if (ctx.client.groups === 'all') return true;
  return groupId !== undefined && ctx.groupAllowed(groupId);
}

/** What it was, as list_groups or list_workflows showed it; null when the
 *  backup does not have it. */
function definitionOf(
  ctx: ToolContext,
  { slice, snapshot }: BackupRecord,
): unknown {
  if (slice.kind === 'all') return null;
  if (slice.kind === 'workflow') {
    const workflow = snapshot.workflows.find((w) => w.id === slice.id);
    return workflow
      ? {
          id: workflow.id,
          name: workflow.name,
          enabled: workflow.enabled,
          trigger: workflow.trigger,
          graph: workflow.graph,
        }
      : null;
  }
  const group = snapshot.groups.find((g) => g.id === slice.groupId);
  if (!group) return null;
  // The secrets DevBar knew when it went, its own among them.
  const redacting = {
    redact: ctx.client.redactSecrets
      ? createRedactor(knownSecrets(snapshot.groups))
      : NO_REDACTION,
  };
  if (slice.kind === 'group') return groupView(redacting, group);
  const where = { group: { id: group.id, name: group.name } };
  const byId = <T extends { id: string }>(items: T[]): T | undefined =>
    items.find((item) => item.id === slice.id);
  if (slice.kind === 'command') {
    const command = byId(group.commands);
    return command ? { ...where, ...commandView(redacting, command) } : null;
  }
  if (slice.kind === 'action') {
    const action = byId(group.actions);
    return action ? { ...where, ...actionView(redacting, action) } : null;
  }
  const script = byId(group.preScripts);
  return script ? { ...where, ...preScriptView(redacting, script) } : null;
}

export const TEMPORARY_TOOLS: readonly ToolDef[] = [
  defineTool({
    name: 'list_removed_temporary_items',
    scope: 'read',
    title: 'List removed temporary items',
    description:
      'Your own temporary items (created with `temporary: true`) that DevBar has removed by itself, newest first, for as long as DevBar keeps its activity history: when, what, why (`temporary_until`, the lifetime it had) and its definition (null once its backup is gone), with secrets hidden as list_groups hides them. To bring one back, create it again with the create_* tools.',
    input: {
      query: z
        .string()
        .max(200)
        .optional()
        .describe(
          'Only items whose name or group contains this text (case-insensitive).',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_LIMIT)
        .optional()
        .describe(`At most this many (default ${DEFAULT_LIMIT}).`),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: ({ query, limit = DEFAULT_LIMIT }, ctx) => {
      const found: unknown[] = [];
      for (const entry of ctx.removedTemporaries(query?.trim() ?? '')) {
        if (found.length >= limit) break;
        const removal = entry.temporary;
        if (!removal) continue;
        const backup = ctx.changes.port.readBackup(removal.backup);
        if (
          backup
            ? !stillVisible(ctx, backup)
            : !visibleWithoutBackup(ctx, removal.groupId)
        )
          continue;
        found.push({
          removedAt: new Date(entry.at).toISOString(),
          kind: removal.kind,
          target: entry.target,
          temporary_until: removal.until,
          definition: backup ? definitionOf(ctx, backup) : null,
        });
      }
      return Promise.resolve({
        data: found,
        target: 'Temporales borrados',
        summary: `${found.length} temporales borrados`,
      });
    },
  }),
];
