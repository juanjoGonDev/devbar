import { z } from 'zod';
import type { ConfirmAnswer } from '../../prompt-model.js';
import type { PromptDesk } from '../prompt-desk.js';
import {
  defineTool,
  ToolError,
  type ToolContext,
  type ToolDef,
} from './tool-kit.js';

const MAX_WAIT_S = 50;
const DEFAULT_WAIT_S = 45;
const KEEP_MS = 15 * 60_000;

type AskStatus = 'answered' | 'expired' | 'cancelled' | 'waiting';

interface AskResult {
  status: AskStatus;
  prompt_id: string;
  answer: string | null;
  answered_by: string | null;
}

interface Entry {
  clientId: string;
  kind: 'confirm' | 'choice' | 'text';
  outcome: Promise<AskResult>;
  result: AskResult | null;
  settledAt: number | null;
}

const books = new WeakMap<PromptDesk, Map<string, Entry>>();

function bookOf(desk: PromptDesk): Map<string, Entry> {
  let book = books.get(desk);
  if (!book) {
    book = new Map();
    books.set(desk, book);
  }
  return book;
}

function prune(book: Map<string, Entry>, now: number): void {
  for (const [id, entry] of book)
    if (entry.settledAt !== null && now - entry.settledAt > KEEP_MS)
      book.delete(id);
}

function resultOf(
  id: string,
  kind: Entry['kind'],
  answer: ConfirmAnswer,
): AskResult {
  const base = { prompt_id: id };
  if (answer.decision === 'later')
    return { ...base, status: 'cancelled', answer: null, answered_by: 'user' };
  const by = answer.by;
  const timedOut = by?.kind === 'timeout';
  const answeredBy = timedOut || by?.kind === 'gone' ? null : 'user';
  if (answer.decision === 'cancel')
    return {
      ...base,
      status: timedOut ? 'expired' : 'cancelled',
      answer: kind === 'confirm' ? 'cancel' : null,
      answered_by: answeredBy,
    };
  return {
    ...base,
    status: timedOut ? 'expired' : 'answered',
    answer: kind === 'confirm' ? 'confirm' : (answer.value ?? null),
    answered_by: answeredBy,
  };
}

async function waitFor(
  ctx: ToolContext,
  entry: Entry,
  id: string,
  seconds: number,
): Promise<AskResult> {
  const waiting: AskResult = {
    status: 'waiting',
    prompt_id: id,
    answer: null,
    answered_by: null,
  };
  if (entry.result || seconds <= 0) return entry.result ?? waiting;
  return Promise.race([
    entry.outcome,
    ctx.sleep(seconds * 1000).then(() => entry.result ?? waiting),
  ]);
}

function summaryOf(result: AskResult, kind: Entry['kind']): string {
  if (result.status === 'waiting') return 'esperando respuesta';
  if (result.status === 'cancelled') return 'cancelada';
  const typed = kind === 'text' && result.answer !== null;
  const answer = typed ? 'Responder' : (result.answer ?? '—');
  return result.status === 'expired' ? `caducó: ${answer}` : answer;
}

function checkDefault(
  type: Entry['kind'],
  options: string[] | undefined,
  value: string | undefined,
): void {
  if (value === undefined) return;
  if (type === 'confirm' && value !== 'confirm' && value !== 'cancel')
    throw new ToolError(
      'default de confirm debe ser confirm o cancel',
      'error',
      '',
    );
  if (type === 'choice' && !(options ?? []).includes(value))
    throw new ToolError('default debe ser una de las opciones', 'error', '');
}

const waitSeconds = z
  .number()
  .int()
  .min(0)
  .max(MAX_WAIT_S)
  .optional()
  .describe(
    `How long this call waits for the answer (max ${MAX_WAIT_S}, default ${DEFAULT_WAIT_S}). If none comes, it returns \`waiting\`: call get_prompt_answer.`,
  );

export const ASK_TOOLS: readonly ToolDef[] = [
  defineTool({
    name: 'ask_user',
    scope: 'ask',
    title: 'Ask the user',
    description:
      'Show the user a native DevBar dialog and get the answer: a confirmation, a choice among options, or a short text. The dialog has its own countdown; when it runs out, `default` is used (or it is cancelled when there is none). Never ask for passwords or secrets.',
    input: {
      type: z.enum(['confirm', 'choice', 'text']),
      message: z.string().min(1).max(2000),
      title: z.string().min(1).max(200).optional(),
      options: z
        .array(z.string().min(1).max(200))
        .min(2)
        .max(10)
        .optional()
        .describe('Required for a choice: 2 to 10 options.'),
      default: z.string().max(4000).optional(),
      placeholder: z.string().max(200).optional(),
      timeout_seconds: z.number().int().min(10).max(600).optional(),
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, ctx) => {
      const kind = args.type;
      if ((kind === 'choice') !== (args.options !== undefined))
        throw new ToolError(
          kind === 'choice'
            ? 'Una pregunta choice necesita options'
            : 'options solo vale para choice',
          'error',
          '',
        );
      checkDefault(kind, args.options, args.default);
      const book = bookOf(ctx.prompts);
      prune(book, ctx.now());
      const onTimeout =
        kind === 'confirm'
          ? args.default === 'confirm'
            ? 'confirm'
            : 'cancel'
          : args.default === undefined
            ? 'cancel'
            : 'confirm';
      const { id, outcome } = ctx.prompts.ask({
        kind,
        name: ctx.client.name,
        title: args.title ?? `${ctx.client.name} pregunta`,
        message: args.message,
        secs: args.timeout_seconds ?? ctx.settings().askDefaultTimeoutSecs,
        onTimeout,
        groupName: null,
        requestedBy: { label: ctx.client.name, verified: true },
        meta: {
          source: 'mcp_ask',
          runOrigin: ctx.origin,
          groupId: null,
          verified: true,
          askerClientId: ctx.client.id,
        },
        ...(args.options ? { options: args.options } : {}),
        ...(kind !== 'confirm' && args.default !== undefined
          ? { defaultValue: args.default }
          : {}),
        ...(args.placeholder === undefined
          ? {}
          : { placeholder: args.placeholder }),
      });
      const entry: Entry = {
        clientId: ctx.client.id,
        kind,
        result: null,
        settledAt: null,
        outcome: outcome.then((answer) => {
          entry.result = resultOf(id, kind, answer);
          entry.settledAt = ctx.now();
          return entry.result;
        }),
      };
      book.set(id, entry);
      const result = await waitFor(
        ctx,
        entry,
        id,
        args.wait_seconds ?? DEFAULT_WAIT_S,
      );
      return {
        data: result,
        target: args.title ?? args.message.slice(0, 80),
        summary: summaryOf(result, kind),
      };
    },
  }),
  defineTool({
    name: 'get_prompt_answer',
    scope: 'ask',
    title: 'Get the answer to a question',
    description:
      'Wait for the answer to a question you asked with ask_user that came back `waiting`.',
    input: {
      prompt_id: z.string().min(1).max(100),
      wait_seconds: waitSeconds,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, ctx) => {
      const entry = bookOf(ctx.prompts).get(args.prompt_id);
      if (!entry || entry.clientId !== ctx.client.id)
        throw new ToolError(
          'No conozco esa pregunta (o ya hace mucho que se respondió)',
          'error',
          args.prompt_id,
        );
      const result = await waitFor(
        ctx,
        entry,
        args.prompt_id,
        args.wait_seconds ?? DEFAULT_WAIT_S,
      );
      return {
        data: result,
        target: args.prompt_id,
        summary: summaryOf(result, entry.kind),
      };
    },
  }),
];
