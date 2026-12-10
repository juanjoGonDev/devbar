import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { AskQuestion } from './args.js';
import {
  askSocketPath,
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

function targetFor(question: AskQuestion, deps: SendDeps): Target | null {
  const endpoint = deps.env.DEVBAR_ASK_ENDPOINT;
  const runToken = deps.env.DEVBAR_ASK_TOKEN;
  if (!question.home && endpoint && runToken)
    return { socketPath: endpoint, token: runToken };
  const home =
    question.home ??
    deps.env.DEVBAR_ASK_HOME ??
    defaultAskHome(deps.platform, deps.env, deps.userHome);
  try {
    const token = deps.readFile(askTokenPath(home, deps.platform)).trim();
    if (!token) return null;
    return { socketPath: askSocketPath(home, deps.platform), token };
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

export async function sendAsk(
  question: AskQuestion,
  deps: SendDeps,
): Promise<AskReply | null> {
  const target = targetFor(question, deps);
  if (!target) return null;
  const socket = await deps.connect(target.socketPath).catch(() => null);
  if (!socket) return null;
  return exchange(
    socket,
    JSON.stringify(requestFor(question, target.token, deps)),
  );
}
