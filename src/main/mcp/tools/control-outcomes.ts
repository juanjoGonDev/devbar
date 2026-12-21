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
