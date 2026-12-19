import type { AskReply, AskRequest } from '../../ask/protocol.js';
import type { RunOrigin } from '../../run-origin.js';
import type { ConfirmQueue } from '../confirm-queue-types.js';
import type { AnswerBy, AskInput, ConfirmAnswer } from '../prompt-model.js';

interface AskRun {
  processId: string;
  origin: RunOrigin;
  groupId: string | null;
  groupName: string | null;
  label: string;
}

export interface AskServiceDeps {
  prompts: Pick<ConfirmQueue, 'ask' | 'cancelPrompt'>;
  newToken(): string;
  describe(processId: string): Omit<AskRun, 'processId' | 'origin'> | null;
  defaultSecs(): number;
}

interface AskCall {
  reply: Promise<AskReply>;
  hangUp(): void;
}

export interface AskService {
  issue(
    processId: string,
    origin: RunOrigin,
  ): { token: string; release: () => void };
  ask(request: AskRequest, externalToken: string): AskCall | null;
}

const EXTERNAL = 'Proceso externo';

function answeredBy(
  by: AnswerBy | undefined,
): 'user' | 'assistant' | 'timeout' | 'gone' {
  if (!by || by.kind === 'user') return 'user';
  return by.kind === 'client' ? 'assistant' : by.kind;
}

function replyFor(answer: ConfirmAnswer, kind: AskRequest['kind']): AskReply {
  if (answer.decision === 'later')
    return {
      outcome: 'cancelled',
      answer: kind === 'confirm' ? 'cancel' : null,
      answeredBy: 'user',
    };
  const by = answeredBy(answer.by);
  const timedOut = by === 'timeout';
  if (answer.decision === 'cancel')
    return {
      outcome: timedOut ? 'timeout' : 'cancelled',
      answer: kind === 'confirm' ? 'cancel' : null,
      answeredBy: by,
    };
  return {
    outcome: timedOut ? 'timeout' : 'answered',
    answer: kind === 'confirm' ? 'confirm' : (answer.value ?? null),
    answeredBy: by,
  };
}

function onTimeout(request: AskRequest): 'confirm' | 'cancel' {
  if (request.kind === 'confirm')
    return request.default === 'confirm' ? 'confirm' : 'cancel';
  return request.default === undefined ? 'cancel' : 'confirm';
}

function askInputFor(
  request: AskRequest,
  run: AskRun | null,
  defaultSecs: number,
): AskInput {
  const external = request.from?.trim() || EXTERNAL;
  return {
    kind: request.kind,
    name: run ? run.label : external,
    title: request.title,
    message: request.message ?? '',
    secs: request.timeoutSecs ?? defaultSecs,
    onTimeout: onTimeout(request),
    groupName: run?.groupName ?? null,
    requestedBy: run
      ? { label: run.label, verified: true }
      : {
          label: request.from ? `${external} (proceso externo)` : external,
          verified: false,
          detail: `PID ${String(request.pid)} · ${request.cwd}`,
        },
    meta: {
      source: 'process_ask',
      runOrigin: run?.origin ?? null,
      groupId: run?.groupId ?? null,
      verified: run !== null,
    },
    ...(request.options ? { options: [...request.options] } : {}),
    ...(request.kind !== 'confirm' && request.default !== undefined
      ? { defaultValue: request.default }
      : {}),
    ...(request.placeholder === undefined
      ? {}
      : { placeholder: request.placeholder }),
  };
}

export function createAskService(deps: AskServiceDeps): AskService {
  const runs = new Map<string, AskRun>();
  const promptsOf = new Map<string, Set<string>>();

  const cancelAll = (token: string): void => {
    for (const id of promptsOf.get(token) ?? []) deps.prompts.cancelPrompt(id);
    promptsOf.delete(token);
  };

  return {
    issue(processId, origin) {
      const token = deps.newToken();
      const described = deps.describe(processId);
      runs.set(token, {
        processId,
        origin,
        groupId: described?.groupId ?? null,
        groupName: described?.groupName ?? null,
        label: described?.label ?? processId,
      });
      return {
        token,
        release: () => {
          runs.delete(token);
          cancelAll(token);
        },
      };
    },
    ask(request, externalToken) {
      const run = runs.get(request.token) ?? null;
      if (!run && (externalToken === '' || request.token !== externalToken))
        return null;
      const { id, outcome } = deps.prompts.ask(
        askInputFor(request, run, deps.defaultSecs()),
      );
      const key = request.token;
      const ids = promptsOf.get(key) ?? new Set<string>();
      ids.add(id);
      promptsOf.set(key, ids);
      const forget = (): void => {
        ids.delete(id);
        if (ids.size === 0 && promptsOf.get(key) === ids) promptsOf.delete(key);
      };
      return {
        reply: outcome.then((answer) => {
          forget();
          return replyFor(answer, request.kind);
        }),
        hangUp: () => {
          forget();
          deps.prompts.cancelPrompt(id);
        },
      };
    },
  };
}
