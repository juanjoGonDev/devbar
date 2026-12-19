/**
 * What a workflow block can hold: a pre-script (the original, and the shape
 * stored refs without `kind` still have), an action, a command or another
 * workflow. Keys, type guards and the lenient/strict reads of one node.
 *
 * Dependency-free on purpose: the renderer imports it as well as main.
 */
import type {
  ActionNodeRef,
  CommandAfterRun,
  CommandNodeOp,
  CommandNodeRef,
  CommandReadyCondition,
  PipelineNodeRef,
  PreStepScriptRef,
  WorkflowNodeRef,
} from '../domain-types.js';

type Raw = Record<string, unknown>;

export const DEFAULT_COMMAND_READY_TIMEOUT_SECS = 60;
export const MAX_COMMAND_READY_TIMEOUT_SECS = 3600;
export const MAX_COMMAND_READY_DELAY_SECS = 3600;
export const MAX_COMMAND_READY_PATTERN_LENGTH = 500;

const COMMAND_OPS: readonly CommandNodeOp[] = ['start', 'stop', 'restart'];
const AFTER_RUN: readonly CommandAfterRun[] = ['keep', 'stopIfStartedHere'];

function record(value: unknown): Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Raw)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function wholeIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : null;
}

export function isScriptRef(ref: PipelineNodeRef): ref is PreStepScriptRef {
  return ref.kind === undefined || ref.kind === 'script';
}

export function isActionRef(ref: PipelineNodeRef): ref is ActionNodeRef {
  return ref.kind === 'action';
}

export function isCommandRef(ref: PipelineNodeRef): ref is CommandNodeRef {
  return ref.kind === 'command';
}

export function isWorkflowRef(ref: PipelineNodeRef): ref is WorkflowNodeRef {
  return ref.kind === 'workflow';
}

/**
 * One key per node, for sets: UUIDs never contain `::`. A script keeps the
 * key it always had; a command is keyed with its operation, so one workflow
 * can start a command and later stop it.
 */
export function pipelineRefKey(ref: PipelineNodeRef): string {
  if (isActionRef(ref)) return `act::${ref.groupId}::${ref.actionId}`;
  if (isCommandRef(ref))
    return `cmd::${ref.groupId}::${ref.commandId}::${ref.op}`;
  if (isWorkflowRef(ref)) return `wf::${ref.workflowId}`;
  return `${ref.groupId}::${ref.scriptId}`;
}

/** The group a node belongs to, or null for a workflow node. */
export function refGroupId(ref: PipelineNodeRef): string | null {
  return isWorkflowRef(ref) ? null : ref.groupId;
}

export function defaultCommandNode(
  groupId: string,
  commandId: string,
): CommandNodeRef {
  return {
    kind: 'command',
    groupId,
    commandId,
    op: 'start',
    ready: { on: 'port', port: null },
    readyTimeoutSecs: DEFAULT_COMMAND_READY_TIMEOUT_SECS,
    afterRun: 'keep',
  };
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function readyCondition(value: unknown): Parsed<CommandReadyCondition> {
  const raw = record(value);
  switch (raw.on) {
    case 'spawn':
      return { ok: true, value: { on: 'spawn' } };
    case 'port': {
      if (raw.port === null || raw.port === undefined)
        return { ok: true, value: { on: 'port', port: null } };
      const port = wholeIn(raw.port, 1, 65535);
      return port === null
        ? { ok: false, error: 'El puerto de «listo» no es válido' }
        : { ok: true, value: { on: 'port', port } };
    }
    case 'log': {
      const pattern = typeof raw.pattern === 'string' ? raw.pattern : '';
      if (!pattern.trim())
        return { ok: false, error: 'Falta el texto de «listo» en el log' };
      if (pattern.length > MAX_COMMAND_READY_PATTERN_LENGTH)
        return { ok: false, error: 'El texto de «listo» es demasiado largo' };
      try {
        new RegExp(pattern);
      } catch {
        return {
          ok: false,
          error: 'El texto de «listo» no es una regex válida',
        };
      }
      return { ok: true, value: { on: 'log', pattern } };
    }
    case 'delay': {
      const secs = wholeIn(raw.secs, 1, MAX_COMMAND_READY_DELAY_SECS);
      return secs === null
        ? { ok: false, error: 'La espera de «listo» no es válida' }
        : { ok: true, value: { on: 'delay', secs } };
    }
    default:
      return { ok: false, error: 'Condición de «listo» desconocida' };
  }
}

function readyTimeout(value: unknown): Parsed<number | null> {
  if (value === null) return { ok: true, value: null };
  if (value === undefined)
    return { ok: true, value: DEFAULT_COMMAND_READY_TIMEOUT_SECS };
  const secs = wholeIn(value, 1, MAX_COMMAND_READY_TIMEOUT_SECS);
  return secs === null
    ? { ok: false, error: 'El tiempo máximo de «listo» no es válido' }
    : { ok: true, value: secs };
}

function commandNode(raw: Raw): Parsed<CommandNodeRef> {
  const groupId = text(raw.groupId);
  const commandId = text(raw.commandId);
  if (!groupId || !commandId)
    return { ok: false, error: 'Un bloque tiene una referencia inválida' };
  const op = COMMAND_OPS.find((candidate) => candidate === raw.op);
  if (!op) return { ok: false, error: 'Operación de comando desconocida' };
  const afterRun =
    raw.afterRun === undefined
      ? 'keep'
      : AFTER_RUN.find((candidate) => candidate === raw.afterRun);
  if (!afterRun)
    return { ok: false, error: 'Qué hacer al terminar no es válido' };
  const ready =
    raw.ready === undefined
      ? ({ ok: true, value: { on: 'port', port: null } } as const)
      : readyCondition(raw.ready);
  if (!ready.ok) return ready;
  const timeout = readyTimeout(raw.readyTimeoutSecs);
  if (!timeout.ok) return timeout;
  return {
    ok: true,
    value: {
      kind: 'command',
      groupId,
      commandId,
      op,
      ready: ready.value,
      readyTimeoutSecs: timeout.value,
      afterRun,
    },
  };
}

/** Strict read of one node: the reason is user-facing (Spanish). */
export function parseNodeRef(value: unknown): Parsed<PipelineNodeRef> {
  const raw = record(value);
  const invalid = {
    ok: false,
    error: 'Un bloque tiene una referencia inválida',
  } as const;
  switch (raw.kind) {
    case undefined:
    case 'script': {
      const groupId = text(raw.groupId);
      const scriptId = text(raw.scriptId);
      return groupId && scriptId
        ? { ok: true, value: { groupId, scriptId } }
        : invalid;
    }
    case 'action': {
      const groupId = text(raw.groupId);
      const actionId = text(raw.actionId);
      return groupId && actionId
        ? { ok: true, value: { kind: 'action', groupId, actionId } }
        : invalid;
    }
    case 'command':
      return commandNode(raw);
    case 'workflow': {
      const workflowId = text(raw.workflowId);
      return workflowId
        ? { ok: true, value: { kind: 'workflow', workflowId } }
        : invalid;
    }
    default:
      return { ok: false, error: 'Tipo de nodo desconocido' };
  }
}

/**
 * Lenient read of one node: what cannot be read is null, and a command's
 * settings that do not read fall back to their defaults one by one.
 */
export function normalizeNodeRef(value: unknown): PipelineNodeRef | null {
  const parsed = parseNodeRef(value);
  if (parsed.ok) return parsed.value;
  const raw = record(value);
  if (raw.kind !== 'command') return null;
  const groupId = text(raw.groupId);
  const commandId = text(raw.commandId);
  if (!groupId || !commandId) return null;
  const fallback = defaultCommandNode(groupId, commandId);
  const op = COMMAND_OPS.find((candidate) => candidate === raw.op);
  const afterRun = AFTER_RUN.find((candidate) => candidate === raw.afterRun);
  const ready = readyCondition(raw.ready);
  const timeout = readyTimeout(raw.readyTimeoutSecs);
  return {
    ...fallback,
    op: op ?? fallback.op,
    afterRun: afterRun ?? fallback.afterRun,
    ready: ready.ok ? ready.value : fallback.ready,
    readyTimeoutSecs: timeout.ok ? timeout.value : fallback.readyTimeoutSecs,
  };
}
