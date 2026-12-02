import type { Workflow } from '../../domain-types.js';
import type { TemporaryMark } from '../../ipc-contract/mcp-api.js';
import { errorMessage } from '../ipc-validators.js';
import type { AuditLog } from './audit-log.js';
import type {
  ConfigChanges,
  ConfigSnapshot,
  UndoSlice,
} from './config-changes.js';
import { handlerError } from './tools/config-apply.js';
import { label } from './tools/tool-kit.js';

/**
 * What an assistant created with `temporary: true`. DevBar removes it itself
 * when the session that created it closes, and on the next start whatever a
 * crash or a force quit left behind; the list is written on every change so
 * a crash never loses it.
 *
 * Removal runs the same handlers delete_* does (a running command or
 * workflow is stopped first) but asks nothing — the user already approved
 * creating it — and is audited with an undo token like any MCP change. An
 * item a workflow that stays still runs (a pre-script, or the group holding
 * it) is kept and stops being temporary; one already gone is just forgotten.
 * A temporary group takes everything in it along.
 */

export type TemporarySlice = Exclude<UndoSlice, { kind: 'all' }>;

export interface TemporaryItem {
  slice: TemporarySlice;
  /** The MCP session that created it. */
  session: string;
  clientId: string;
  clientName: string;
}

export interface TemporaryItemsDeps {
  /** The list as it is on disk, or null when there is none. */
  load(): string | null;
  save(content: string): void;
  changes: ConfigChanges;
  audit: AuditLog;
  /** The list changed: the windows mark what is temporary. */
  changed(marks: TemporaryMark[]): void;
}

export interface TemporaryItems {
  add(item: TemporaryItem): void;
  /** What is temporary now, and who created it. */
  list(): TemporaryMark[];
  /** Removes what `session` created, or everything left over (startup).
   *  Never throws: a session closing or MCP starting must not fail on it. */
  sweep(session?: string): Promise<void>;
}

function markOf({ slice, clientName }: TemporaryItem): TemporaryMark {
  if (slice.kind === 'workflow')
    return {
      kind: 'workflow',
      groupId: null,
      id: slice.id,
      client: clientName,
    };
  if (slice.kind === 'group')
    return {
      kind: 'group',
      groupId: slice.groupId,
      id: slice.groupId,
      client: clientName,
    };
  return {
    kind: slice.kind,
    groupId: slice.groupId,
    id: slice.id,
    client: clientName,
  };
}

/** The handler delete_* calls for it, and its payload. */
function removal(slice: TemporarySlice): [string, unknown] {
  if (slice.kind === 'workflow')
    return ['workflows:delete', { workflowId: slice.id }];
  if (slice.kind === 'group') return ['groups:delete', slice.groupId];
  const { groupId, id } = slice;
  if (slice.kind === 'command')
    return ['commands:delete', { groupId, commandId: id }];
  if (slice.kind === 'action')
    return ['actions:delete', { groupId, actionId: id }];
  return ['preScripts:delete', { groupId, scriptId: id }];
}

/** Workflows first, then what lives in groups, then the groups. */
const ORDER: Record<TemporarySlice['kind'], number> = {
  workflow: 0,
  command: 1,
  action: 1,
  prescript: 1,
  group: 2,
};

function parse(content: string | null): TemporaryItem[] {
  try {
    const value: unknown = JSON.parse(content ?? '[]');
    if (!Array.isArray(value)) return [];
    return (value as (Partial<TemporaryItem> | null)[]).filter(
      (item): item is TemporaryItem =>
        typeof item?.session === 'string' &&
        typeof item.slice?.kind === 'string',
    );
  } catch {
    return [];
  }
}

/** Its audit target («Back › Vite»), or null when it no longer exists. */
function targetOf(
  slice: TemporarySlice,
  snapshot: ConfigSnapshot,
): string | null {
  if (slice.kind === 'workflow')
    return snapshot.workflows.find((w) => w.id === slice.id)?.name ?? null;
  const group = snapshot.groups.find((g) => g.id === slice.groupId);
  if (!group || slice.kind === 'group') return group?.name ?? null;
  const items =
    slice.kind === 'command'
      ? group.commands
      : slice.kind === 'action'
        ? group.actions
        : group.preScripts;
  const item = items.find((candidate) => candidate.id === slice.id);
  return item ? label(group.name, item.name) : null;
}

export function createTemporaryItems(deps: TemporaryItemsDeps): TemporaryItems {
  let items = parse(deps.load());
  // A list that cannot be written costs the leftovers' cleanup after a
  // crash, never the session or the MCP switch: neither may throw.
  const list = (): TemporaryMark[] => items.map(markOf);
  const persist = (): void => {
    deps.changed(list());
    try {
      deps.save(JSON.stringify(items));
    } catch (failure) {
      console.warn(`[mcp] temporary.json: ${errorMessage(failure)}`);
    }
  };

  const remove = async (item: TemporaryItem, target: string): Promise<void> => {
    const { slice } = item;
    const [channel, payload] = removal(slice);
    let error: string | null;
    let undoToken: string | undefined;
    try {
      undoToken = deps.changes.backup(slice);
      error = handlerError(
        await deps.changes.port.invoke(channel, payload),
        'No se pudo borrar',
      );
    } catch (failure) {
      error = errorMessage(failure);
    }
    deps.audit.record({
      clientId: item.clientId,
      clientName: item.clientName,
      tool: `delete_${slice.kind}`,
      target,
      result: error ? 'error' : 'ok',
      summary: error ?? 'temporal: borrado por DevBar',
      ...(error || undoToken === undefined ? {} : { undoToken }),
    });
  };

  const sweepNow = async (session?: string): Promise<void> => {
    const mine = items.filter(
      (item) => session === undefined || item.session === session,
    );
    if (mine.length === 0) return;
    const snapshot = deps.changes.port.snapshot();
    const leaving = new Set(
      mine.flatMap(({ slice }) => (slice.kind === 'workflow' ? slice.id : [])),
    );
    const staying: Workflow[] = snapshot.workflows.filter(
      (w) => !leaving.has(w.id),
    );
    const used = (groupId: string, scriptId?: string): boolean =>
      staying.some((w) =>
        w.graph.blocks.some((block) =>
          block.scripts.some(
            (ref) =>
              ref.groupId === groupId &&
              (scriptId === undefined || ref.scriptId === scriptId),
          ),
        ),
      );
    const groupsLeaving = new Set(
      mine.flatMap(({ slice }) =>
        slice.kind === 'group' && !used(slice.groupId) ? slice.groupId : [],
      ),
    );
    const ordered = [...mine].sort(
      (a, b) => ORDER[a.slice.kind] - ORDER[b.slice.kind],
    );
    for (const item of ordered) {
      const { slice } = item;
      const target = targetOf(slice, snapshot);
      // Skipped: kept because a staying workflow uses it, or leaving
      // with its group anyway.
      const skip =
        slice.kind === 'group'
          ? !groupsLeaving.has(slice.groupId)
          : slice.kind !== 'workflow' &&
            (groupsLeaving.has(slice.groupId) ||
              (slice.kind === 'prescript' && used(slice.groupId, slice.id)));
      if (target !== null && !skip) await remove(item, target);
    }
    items = items.filter((item) => !mine.includes(item));
    persist();
  };

  return {
    list,
    add: (item) => {
      items.push(item);
      persist();
    },
    sweep: async (session) => {
      try {
        await sweepNow(session);
      } catch (failure) {
        console.warn(
          `[mcp] no se pudieron borrar los temporales: ${errorMessage(failure)}`,
        );
      }
    },
  };
}
