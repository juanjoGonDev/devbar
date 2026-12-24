import { makeActionId } from '../../../compound-id.js';
import { ToolError, type ToolContext, type ToolOutcome } from './tool-kit.js';

export const CANCELLED = 'Cancelado en el diálogo de confirmación de DevBar.';

export function stoppedAnyway(
  ctx: ToolContext,
  t: { processId: string; target: string },
  result: { cancelled?: boolean; error?: string | undefined },
): ToolOutcome | null {
  if (!result.cancelled) return null;
  if (ctx.runtime.processState(t.processId).status !== 'stopped') return null;
  const data = { ok: true, status: 'stopped', note: result.error ?? null };
  return { data, target: t.target, summary: 'parado' };
}

export function outcomeOf(
  result: { ok: boolean; error?: string | undefined; cancelled?: boolean },
  target: string,
  verb: string,
): void {
  if (result.cancelled)
    throw new ToolError(result.error ?? CANCELLED, 'rejected', target);
  if (!result.ok)
    throw new ToolError(result.error ?? `No se pudo ${verb}`, 'error', target);
}

export function watchActionEnd(
  ctx: ToolContext,
  groupId: string,
  actionId: string,
) {
  const processId = makeActionId(groupId, actionId);
  const read = () => ({
    state: ctx.runtime.processState(processId),
    logs: ctx.runtime.logs(processId),
  });
  let ended: ReturnType<typeof read> | null = null;
  const stop = ctx.runtime.onRun((run) => {
    if (run.kind !== 'action') return;
    if (run.groupId !== groupId || run.id !== actionId) return;
    ended = run.running ? null : (ended ?? read());
  });
  return { stop, now: () => ended ?? read() };
}
