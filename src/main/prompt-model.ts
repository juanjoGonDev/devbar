import type {
  PrescriptConfirmContext,
  PromptKind,
  PromptRequester,
} from '../ipc-contract.js';
import type { Action, Command } from '../domain-types.js';
import type { RunOrigin } from '../run-origin.js';

export type AnswerBy =
  | { kind: 'user' }
  | { kind: 'timeout' }
  | { kind: 'gone' }
  | { kind: 'client'; clientId: string; clientName: string; reason: string };

export type ConfirmAnswer =
  | { decision: 'cancel'; yielded?: true; by?: AnswerBy }
  | { decision: 'confirm'; resume: boolean; value?: string; by?: AnswerBy }
  | { decision: 'later'; at: number; resume: boolean };

export type CancelAnswer = Extract<ConfirmAnswer, { decision: 'cancel' }>;

export const CANCEL: CancelAnswer = { decision: 'cancel' };
export const USER: AnswerBy = { kind: 'user' };
const TIMEOUT: AnswerBy = { kind: 'timeout' };
export const GONE: AnswerBy = { kind: 'gone' };

export type PromptSource =
  | 'element_confirm'
  | 'prescript_confirm'
  | 'workflow_confirm'
  | 'process_ask'
  | 'terminal_prompt'
  | 'mcp_ask';

export interface PromptMeta {
  source: PromptSource;
  runOrigin: RunOrigin | null;
  groupId: string | null;
  verified: boolean;
  escalated: { clientId: string; clientName: string; note: string } | null;
  askedAt: number;
  askerClientId?: string;
  secret?: boolean;
  needsTerminal?: boolean;
}

export interface PendingPrompt {
  id: string;
  kind: PromptKind;
  name: string;
  title: string;
  message: string;
  command: string;
  groupName: string | null;
  options: string[];
  defaultValue: string | null;
  onTimeout: 'confirm' | 'cancel';
  deadline: number | null;
  shown: boolean;
  meta: PromptMeta;
}

export interface AskInput {
  kind: PromptKind;
  name: string;
  title?: string;
  message: string;
  options?: string[];
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  secs: number;
  onTimeout: 'confirm' | 'cancel';
  groupName: string | null;
  requestedBy: PromptRequester;
  meta: Omit<PromptMeta, 'escalated' | 'askedAt'>;
}

export type PromptAnswerResult =
  'applied' | 'already_answered' | 'invalid_answer';

export interface PromptAnswer {
  decision: 'confirm' | 'cancel';
  value?: string;
}

const MAX_TEXT_ANSWER = 4000;

export function withBy(answer: CancelAnswer, by: AnswerBy): ConfirmAnswer {
  return { ...answer, by };
}

export function acceptsValue(
  context: PrescriptConfirmContext,
  value: string | undefined,
): boolean {
  const kind = context.kind ?? 'confirm';
  if (kind === 'confirm') return value === undefined;
  if (value === undefined) return false;
  if (kind === 'choice') return (context.options ?? []).includes(value);
  return value.length <= MAX_TEXT_ANSWER;
}

export function confirmed(answer: PromptAnswer, by: AnswerBy): ConfirmAnswer {
  if (answer.decision === 'cancel') return withBy(CANCEL, by);
  return {
    decision: 'confirm',
    resume: true,
    ...(answer.value === undefined ? {} : { value: answer.value }),
    by,
  };
}

export function timeoutAnswer(context: PrescriptConfirmContext): ConfirmAnswer {
  if (context.onTimeout !== 'confirm') return withBy(CANCEL, TIMEOUT);
  const kind = context.kind ?? 'confirm';
  if (kind === 'confirm') return confirmed({ decision: 'confirm' }, TIMEOUT);
  if (context.defaultValue === undefined) return withBy(CANCEL, TIMEOUT);
  return confirmed(
    { decision: 'confirm', value: context.defaultValue },
    TIMEOUT,
  );
}

export function requester(runOrigin: RunOrigin | null): PromptRequester | null {
  if (!runOrigin || runOrigin.via === 'user') return null;
  if (runOrigin.via === 'mcp')
    return { label: runOrigin.clientName, verified: true };
  return {
    label: runOrigin.via === 'schedule' ? 'Programación' : 'Arranque',
    verified: true,
  };
}

export function askContext(
  input: AskInput,
  logo: string,
): PrescriptConfirmContext {
  return {
    name: input.name,
    command: '',
    secs: input.secs,
    onTimeout: input.onTimeout,
    logo,
    groupName: input.groupName,
    title: input.title ?? input.name,
    kind: input.kind,
    message: input.message,
    requestedBy: input.requestedBy,
    confirmLabel:
      input.confirmLabel ??
      (input.kind === 'confirm' ? 'Aceptar' : 'Responder'),
    cancelLabel: input.cancelLabel ?? 'Cancelar',
    ...(input.meta.secret ? { secret: true } : {}),
    ...(input.meta.source === 'terminal_prompt'
      ? {
          opensInactive: true,
          ...(input.kind === 'text' ? {} : { clickToConfirm: true }),
        }
      : {}),
    ...(input.options ? { options: [...input.options] } : {}),
    ...(input.defaultValue === undefined
      ? {}
      : { defaultValue: input.defaultValue }),
    ...(input.placeholder ? { placeholder: input.placeholder } : {}),
  };
}

export function secsUntil(deadline: number, now: number): number {
  return Math.max(1, Math.ceil((deadline - now) / 1000));
}

export function elementScript(target: Action | Command, stopLine?: string) {
  const script = {
    name: target.name,
    command: target.command,
    args: target.args,
    confirmSecs: target.confirmSecs,
    confirmOnTimeout: target.confirmOnTimeout,
    ...(target.confirmReason ? { confirmReason: target.confirmReason } : {}),
  };
  if (stopLine === undefined) return script;
  return {
    ...script,
    command: stopLine,
    args: [],
    confirmOnTimeout: 'cancel' as const,
    title: `¿Detener «${target.name}» con su comando de parada?`,
    confirmLabel: 'Detener',
  };
}
