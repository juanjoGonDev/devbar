import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { AskQuestion } from './args.js';
import {
  readTokenFile,
  askTokenPath,
  defaultAskHome,
  parseAskReply,
  type AskReply,
  type AskRequest,
} from './protocol.js';

export interface SendDeps {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  userHome: string;
  pid: number;
  cwd: string;
  readFile(path: string): string;
  connect(path: string): Promise<Duplex>;
}

interface Target {
  socketPath: string;
  token: string;
}

function runTarget(question: AskQuestion, deps: SendDeps): Target | null {
  const endpoint = deps.env.DEVBAR_ASK_ENDPOINT;
  const runToken = deps.env.DEVBAR_ASK_TOKEN;
  return !question.home && endpoint && runToken
    ? { socketPath: endpoint, token: runToken }
    : null;
}

function externalTarget(question: AskQuestion, deps: SendDeps): Target | null {
  const home =
    question.home ??
    deps.env.DEVBAR_ASK_HOME ??
    defaultAskHome(deps.platform, deps.env, deps.userHome);
  try {
    return readTokenFile(
      deps.readFile(askTokenPath(home, deps.platform)),
      home,
      deps.platform,
    );
  } catch {
    return null;
  }
}

function requestFor(
  question: AskQuestion,
  token: string,
  deps: SendDeps,
): AskRequest {
  const optional = <K extends keyof AskQuestion>(key: K) =>
    question[key] === undefined ? {} : { [key]: question[key] };
  return {
    devbarAsk: 1,
    token,
    kind: question.kind,
    title: question.title,
    pid: deps.pid,
    cwd: deps.cwd,
    ...optional('message'),
    ...optional('options'),
    ...optional('default'),
    ...optional('placeholder'),
    ...optional('timeoutSecs'),
    ...optional('from'),
  };
}

function exchange(socket: Duplex, line: string): Promise<AskReply | null> {
  return new Promise((resolve) => {
    const decoder = new StringDecoder('utf8');
    let received = '';
    let settled = false;
    const settle = (reply: AskReply | null): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reply);
    };
    socket.on('data', (chunk: Buffer) => {
      received += decoder.write(chunk);
      const newline = received.indexOf('\n');
      if (newline !== -1) settle(parseAskReply(received.slice(0, newline)));
    });
    socket.once('error', () => settle(null));
    socket.once('close', () => settle(null));
    socket.write(line + '\n');
  });
}

const UNREACHABLE = 'unreachable';

export async function sendAsk(
  question: AskQuestion,
  deps: SendDeps,
): Promise<AskReply | null> {
  const outside = async (): Promise<AskReply | null> => {
    const reply = await sendTo(externalTarget(question, deps), question, deps);
    return reply === UNREACHABLE ? null : reply;
  };
  const run = runTarget(question, deps);
  if (!run) return outside();
  const reply = await sendTo(run, question, deps);
  if (reply === UNREACHABLE) return outside();
  if (reply?.outcome !== 'error' || reply.denied !== true) return reply;
  return (await outside()) ?? reply;
}

async function sendTo(
  target: Target | null,
  question: AskQuestion,
  deps: SendDeps,
): Promise<AskReply | null | typeof UNREACHABLE> {
  if (!target) return UNREACHABLE;
  const socket = await deps.connect(target.socketPath).catch(() => null);
  if (!socket) return UNREACHABLE;
  return exchange(
    socket,
    JSON.stringify(requestFor(question, target.token, deps)),
  );
}
