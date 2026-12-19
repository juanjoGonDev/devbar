import type { TemporaryLifetime } from '../../../ipc-contract/mcp-api.js';
import type { EntityDiff } from '../config-diff.js';
import type { UndoSlice } from '../config-changes.js';
import type { TemporaryRequest, TemporarySlice } from '../temporary-items.js';
import { prepareIcon } from './images.js';
import type { ImageInput } from './config-schemas.js';
import { ToolError, type ToolContext, type ToolOutcome } from './tool-kit.js';

/**
 * The one way an assistant's configuration change happens: nothing changed
 * means nothing is asked; otherwise the user confirms the diff in DevBar as
 * the client's config policy says (always by default, once per target, or
 * not at all), the whole config is backed up for the slice it touches, and
 * only then is the change written through the app's own handler. Whether it
 * was asked or not, the outcome carries the diff and the undo token the
 * audit log keeps.
 */

export interface ChangeRequest {
  title: string;
  subtitle: string;
  target: string;
  change: EntityDiff;
  reason?: string | undefined;
  slice: UndoSlice;
  /** Created with `temporary: true`: when DevBar removes it. */
  temporary?: TemporaryRequest | undefined;
  /** Runs once confirmed; answers an error to report, or null. */
  write(): Promise<string | null>;
  /** What the assistant reads back on success. */
  data?: () => unknown;
}

export async function applyChange(
  ctx: ToolContext,
  request: ChangeRequest,
): Promise<ToolOutcome> {
  if (request.change.changed.length === 0)
    return {
      data: { ok: true, changed: false },
      target: request.target,
      summary: 'sin cambios',
    };
  await ctx.confirmChange({
    title: request.title,
    subtitle: request.subtitle,
    risk: request.change.risk,
    diff: request.change.diff,
    groupId: 'groupId' in request.slice ? request.slice.groupId : null,
    reason: request.reason,
  });
  const undoToken = ctx.changes.backup(request.slice);
  const error = await request.write();
  if (error) throw new ToolError(error, 'error', request.target);
  if (request.temporary && request.slice.kind !== 'all')
    ctx.markTemporary(request.slice, request.temporary);
  return {
    data: {
      ok: true,
      changed: request.change.changed,
      ...(request.data ? { result: request.data() } : {}),
    },
    target: request.target,
    summary: request.change.changed.join(', '),
    diff: request.change.diff,
    undoToken,
  };
}

/** The `temporary*` arguments of a create_* tool (TEMPORARY_INPUT). */
interface TemporaryArgs {
  temporary?: boolean | undefined;
  temporary_until?: TemporaryLifetime | undefined;
  temporary_seconds?: number | undefined;
}

/**
 * When a created item goes, or undefined when it is not temporary. Refused
 * before anything is asked: arguments that make no sense together, or a
 * lifetime the item cannot have.
 */
export function temporaryRequest(
  kind: TemporarySlice['kind'],
  args: TemporaryArgs,
): TemporaryRequest | undefined {
  const until = args.temporary_until ?? 'devbar_closes';
  const seconds = args.temporary_seconds;
  if (!args.temporary) {
    if (args.temporary_until !== undefined || seconds !== undefined)
      throw new ToolError(
        'temporary_until y temporary_seconds solo valen con temporary: true',
      );
    return undefined;
  }
  if (until === 'after_run' && (kind === 'group' || kind === 'prescript'))
    throw new ToolError(
      `temporary_until "after_run" es para comandos, acciones y workflows: ${kind === 'group' ? 'un grupo' : 'un pre-script'} no se ejecuta por sí solo`,
    );
  if (until === 'after_time' && seconds === undefined)
    throw new ToolError(
      'temporary_until "after_time" necesita temporary_seconds: los segundos que faltan para borrarlo',
    );
  if (seconds !== undefined && until !== 'after_time' && until !== 'after_run')
    throw new ToolError(
      `temporary_seconds no vale con temporary_until "${until}": solo con "after_time" (el plazo) o "after_run" (la espera tras ejecutarse)`,
    );
  return seconds === undefined ? { until } : { until, seconds };
}

/** An `image` becomes the icon, stored only when the change is applied. */
export async function iconFields(
  ctx: ToolContext,
  args: { icon?: string | undefined; image?: ImageInput | undefined },
): Promise<{ icon?: string; storeIcon: () => Promise<void> }> {
  if (!args.image)
    return {
      ...(args.icon !== undefined ? { icon: args.icon } : {}),
      storeIcon: () => Promise.resolve(),
    };
  const prepared = await prepareIcon(ctx.changes.port, args.image);
  return { icon: prepared.ref, storeIcon: () => prepared.store() };
}

/** The keys of `args` that were given, minus the tool's own parameters. */
export function given(
  args: Record<string, unknown>,
  skip: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) => value !== undefined && !skip.includes(key),
    ),
  );
}

/** What an `{ ok, error }` handler answer means for `write`. */
export function handlerError(result: unknown, fallback: string): string | null {
  if (result === null || result === undefined) return fallback;
  const outcome = result as { ok?: unknown; error?: unknown };
  if (outcome.ok === false)
    return typeof outcome.error === 'string' ? outcome.error : fallback;
  return null;
}
