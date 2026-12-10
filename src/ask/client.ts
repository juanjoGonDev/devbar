import type { Duplex, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { parseAskArgs, type AskCommand } from './args.js';
import {
  ASK_EXIT,
  askSocketPath,
  askTokenPath,
  defaultAskHome,
  exitCodeFor,
  parseAskReply,
  type AskReply,
  type AskRequest,
} from './protocol.js';

export interface AskClientDeps {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  userHome: string;
  pid: number;
  cwd: string;
  stdout: Writable;
  stderr: Writable;
  readFile(path: string): string;
  connect(path: string): Promise<Duplex>;
  exit(code: number): void;
}

const ASK_UNAVAILABLE =
  'devbar ask: DevBar no está abierto o no se puede contactar con él.';

interface Target {
  socketPath: string;
  token: string;
}

function targetFor(command: AskCommand, deps: AskClientDeps): Target | null {
  const endpoint = deps.env.DEVBAR_ASK_ENDPOINT;
  const runToken = deps.env.DEVBAR_ASK_TOKEN;
  if (!command.home && endpoint && runToken)
    return { socketPath: endpoint, token: runToken };
  const home =
    command.home ??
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
  command: AskCommand,
  token: string,
  pid: number,
  cwd: string,
): AskRequest {
  return {
    devbarAsk: 1,
    token,
    kind: command.kind,
    title: command.title,
    pid,
    cwd,
    ...(command.message === undefined ? {} : { message: command.message }),
    ...(command.options ? { options: command.options } : {}),
    ...(command.default === undefined ? {} : { default: command.default }),
    ...(command.placeholder === undefined
      ? {}
      : { placeholder: command.placeholder }),
    ...(command.timeoutSecs === undefined
      ? {}
      : { timeoutSecs: command.timeoutSecs }),
    ...(command.from === undefined ? {} : { from: command.from }),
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

function print(command: AskCommand, reply: AskReply, deps: AskClientDeps) {
  if (reply.outcome === 'error') {
    deps.stderr.write(`devbar ask: ${reply.message}\n`);
    return;
  }
  if (command.json)
    deps.stdout.write(
      JSON.stringify({
        answer: reply.answer,
        outcome: reply.outcome,
        answeredBy: reply.answeredBy,
      }) + '\n',
    );
  else if (reply.answer !== null) deps.stdout.write(reply.answer + '\n');
}

export async function runAsk(deps: AskClientDeps): Promise<void> {
  const parsed = parseAskArgs(deps.argv);
  if (!parsed.ok) {
    deps.stderr.write(parsed.error + '\n');
    deps.exit(ASK_EXIT.usage);
    return;
  }
  const { command } = parsed;
  const target = targetFor(command, deps);
  let socket: Duplex | null = null;
  if (target) socket = await deps.connect(target.socketPath).catch(() => null);
  if (!target || !socket) {
    deps.stderr.write(ASK_UNAVAILABLE + '\n');
    deps.exit(ASK_EXIT.unavailable);
    return;
  }
  const request = requestFor(command, target.token, deps.pid, deps.cwd);
  const reply = await exchange(socket, JSON.stringify(request));
  if (!reply) {
    deps.stderr.write(ASK_UNAVAILABLE + '\n');
    deps.exit(ASK_EXIT.unavailable);
    return;
  }
  print(command, reply, deps);
  deps.exit(exitCodeFor(reply));
}
