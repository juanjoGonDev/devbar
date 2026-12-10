import { createHash } from 'node:crypto';
import path from 'node:path';

export const ASK_EXIT = {
  answered: 0,
  cancelled: 1,
  timedOut: 2,
  unavailable: 3,
  usage: 4,
} as const;

export const ASK_LIMITS = {
  title: 200,
  message: 4000,
  option: 200,
  options: 20,
  value: 4000,
  from: 80,
  cwd: 1000,
  minSecs: 1,
  maxSecs: 600,
  line: 64 * 1024,
} as const;

export type AskKind = 'confirm' | 'choice' | 'text';

export interface AskRequest {
  devbarAsk: 1;
  token: string;
  kind: AskKind;
  title: string;
  message?: string;
  options?: string[];
  default?: string;
  placeholder?: string;
  timeoutSecs?: number;
  from?: string;
  pid: number;
  cwd: string;
}

type AskOutcome = 'answered' | 'cancelled' | 'timeout';
type AskAnsweredBy = 'user' | 'assistant' | 'timeout' | 'gone';

export type AskReply =
  | {
      outcome: AskOutcome;
      answer: string | null;
      answeredBy: AskAnsweredBy;
    }
  | { outcome: 'error'; message: string; denied?: true };

const SOCKET_FILE = 'devbar-ask.sock';
const TOKEN_FILE = 'token';

const PIPE_PREFIX = '\\\\.\\pipe\\devbar-ask-';
const PIPE_NAME = /^\\\\\.\\pipe\\devbar-ask-[\w-]{16,64}$/;

export function askSocketPath(
  home: string,
  platform: NodeJS.Platform,
  nonce?: string,
): string {
  if (platform === 'win32') {
    const digest = createHash('sha256')
      .update(path.win32.resolve(home).toLowerCase())
      .digest('hex')
      .slice(0, 24);
    return `${PIPE_PREFIX}${nonce ?? digest}`;
  }
  return path.posix.join(home, SOCKET_FILE);
}

export function tokenFileContent(token: string, socketPath: string): string {
  return PIPE_NAME.test(socketPath) ? `${token}\n${socketPath}` : token;
}

export function readTokenFile(
  content: string,
  home: string,
  platform: NodeJS.Platform,
): { token: string; socketPath: string } | null {
  const [token = '', pipe = ''] = content.split(/\r?\n/).map((s) => s.trim());
  if (!token) return null;
  if (platform !== 'win32')
    return { token, socketPath: askSocketPath(home, platform) };
  return PIPE_NAME.test(pipe) ? { token, socketPath: pipe } : null;
}

export function askTokenPath(home: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? path.win32.join(home, TOKEN_FILE)
    : path.posix.join(home, TOKEN_FILE);
}

function absolute(value: string | undefined, platform: NodeJS.Platform) {
  const trimmed = (value ?? '').trim();
  const lib = platform === 'win32' ? path.win32 : path.posix;
  return trimmed !== '' && lib.isAbsolute(trimmed) ? trimmed : null;
}

export function defaultAskHome(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  userHome: string,
): string {
  if (platform === 'darwin')
    return path.posix.join(
      userHome,
      'Library',
      'Application Support',
      'DevBar',
      'ask',
    );
  if (platform === 'win32')
    return path.win32.join(
      absolute(env.APPDATA, platform) ??
        path.win32.join(userHome, 'AppData', 'Roaming'),
      'DevBar',
      'ask',
    );
  return path.posix.join(
    absolute(env.XDG_CONFIG_HOME, platform) ??
      path.posix.join(userHome, '.config'),
    'DevBar',
    'ask',
  );
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const optional = (value: unknown, max: number): boolean =>
  value === undefined || isText(value, max);

function validOptions(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= ASK_LIMITS.options &&
    value.every((option) => isText(option, ASK_LIMITS.option) && option !== '')
  );
}

function validDefault(request: Partial<AskRequest>): boolean {
  const value = request.default;
  if (value === undefined) return true;
  if (!isText(value, ASK_LIMITS.value)) return false;
  if (request.kind === 'confirm')
    return value === 'confirm' || value === 'cancel';
  if (request.kind === 'choice')
    return request.options?.includes(value) ?? false;
  return true;
}

function validShape(request: Partial<AskRequest>): boolean {
  const secs = request.timeoutSecs;
  return (
    request.devbarAsk === 1 &&
    isText(request.token, 512) &&
    request.token !== '' &&
    (request.kind === 'confirm' ||
      request.kind === 'choice' ||
      request.kind === 'text') &&
    isText(request.title, ASK_LIMITS.title) &&
    request.title.trim() !== '' &&
    optional(request.message, ASK_LIMITS.message) &&
    optional(request.placeholder, ASK_LIMITS.option) &&
    optional(request.from, ASK_LIMITS.from) &&
    isText(request.cwd, ASK_LIMITS.cwd) &&
    Number.isInteger(request.pid) &&
    (secs === undefined ||
      (Number.isInteger(secs) &&
        secs >= ASK_LIMITS.minSecs &&
        secs <= ASK_LIMITS.maxSecs))
  );
}

export function parseAskRequest(line: string): AskRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const request = value as Partial<AskRequest>;
  if (!validShape(request)) return null;
  if (
    request.kind === 'choice'
      ? !validOptions(request.options)
      : request.options !== undefined
  )
    return null;
  return validDefault(request) ? (request as AskRequest) : null;
}

export function parseAskReply(line: string): AskReply | null {
  try {
    const value = JSON.parse(line) as Partial<Record<string, unknown>>;
    if (value.outcome === 'error')
      return typeof value.message === 'string'
        ? {
            outcome: 'error',
            message: value.message,
            ...(value.denied === true ? { denied: true as const } : {}),
          }
        : null;
    if (
      (value.outcome === 'answered' ||
        value.outcome === 'cancelled' ||
        value.outcome === 'timeout') &&
      (value.answer === null || typeof value.answer === 'string') &&
      (value.answeredBy === 'user' ||
        value.answeredBy === 'assistant' ||
        value.answeredBy === 'timeout' ||
        value.answeredBy === 'gone')
    )
      return {
        outcome: value.outcome,
        answer: value.answer,
        answeredBy: value.answeredBy,
      };
    return null;
  } catch {
    return null;
  }
}

export function exitCodeFor(reply: AskReply): number {
  if (reply.outcome === 'answered') return ASK_EXIT.answered;
  if (reply.outcome === 'cancelled') return ASK_EXIT.cancelled;
  if (reply.outcome === 'timeout') return ASK_EXIT.timedOut;
  return ASK_EXIT.unavailable;
}
