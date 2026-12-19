import type { WorkflowNodeRef } from '../domain-types.js';
import {
  skipBrokenRef,
  type ChildRunResult,
  type OneResult,
  type RunHandle,
  type RunOneDeps,
} from './node-contract.js';

const ABORTED = Symbol('aborted');

function outcomeOf(
  result: ChildRunResult | typeof ABORTED,
  label: string,
): { result: OneResult; line: string; level: 'warn' | 'error' | null } {
  if (result === ABORTED)
    return {
      result: {
        ok: false,
        code: null,
        error: 'aborted',
        cancelled: true,
        reason: 'Cancelado',
      },
      line: `${label}: se deja de esperar`,
      level: null,
    };
  if (result.ok)
    return result.warned === true
      ? {
          result: { ok: true, code: null, warned: true },
          line: `${label} completado con avisos`,
          level: 'warn',
        }
      : {
          result: { ok: true, code: null },
          line: `${label} completado`,
          level: null,
        };
  if (result.cancelled === true)
    return {
      result: {
        ok: false,
        code: null,
        error: 'workflow_cancelled',
        cancelled: true,
        reason: `${label} cancelado`,
      },
      line: `${label} cancelado`,
      level: null,
    };
  return {
    result: {
      ok: false,
      code: null,
      error: 'workflow_failed',
      reason: `${label} fallido`,
    },
    line: `${label} fallido`,
    level: 'error',
  };
}

export async function runWorkflowNode(
  ref: WorkflowNodeRef,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const say = (line: string, level: 'warn' | 'error' | null = null): void =>
    deps.pushAggregatorLog(handle.aggregatorId, `── ${line} ──`, level);
  if (deps.shouldAbort?.() === true)
    return {
      ok: false,
      code: null,
      error: 'aborted',
      cancelled: true,
      reason: 'Cancelado',
    };
  const call = deps.callWorkflow?.(
    ref.workflowId,
    deps.chain ?? [],
    handle.origin,
  ) ?? {
    ok: false,
    reason: 'No se pueden encadenar workflows aquí',
  };
  if (!call.ok) {
    if (call.missing === true) return skipBrokenRef(handle, deps, 'workflow');
    say(call.reason, 'error');
    return {
      ok: false,
      code: null,
      error: 'workflow_refused',
      reason: call.reason,
    };
  }
  const label = `Workflow «${call.name}»`;
  deps.onStarted?.();
  say(
    call.adopted
      ? `${label} ya estaba en curso: se espera a que termine`
      : `${label} iniciando`,
  );
  let abort: (() => void) | null = null;
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    abort = () => resolve(ABORTED);
  });
  let settled = false;
  deps.onAbort?.(() => {
    if (settled) return;
    if (call.adopted) abort?.();
    else call.cancel();
  });
  const result = await Promise.race([call.result, aborted]);
  settled = true;
  const outcome = outcomeOf(result, label);
  say(outcome.line, outcome.level);
  return outcome.result;
}
