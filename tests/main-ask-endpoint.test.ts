import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAsk } from '../src/ask/client.js';
import { askDevBar, AskUsageError } from '../src/ask/library.js';
import { askTokenPath, tokenFileContent } from '../src/ask/protocol.js';
import { connectSocket } from '../src/mcp/bridge.js';
import { createConfirmQueue } from '../src/main/confirm-queue.js';
import {
  createAskEndpoint,
  type AskEndpoint,
} from '../src/main/ask/ask-endpoint.js';
import {
  createAskService,
  type AskService,
} from '../src/main/ask/ask-service.js';
import { SCHEDULE_ORIGIN } from '../src/run-origin.js';

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function collect(stream: PassThrough): () => string {
  let text = '';
  stream.on('data', (chunk: Buffer) => (text += chunk.toString()));
  return () => text;
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1)
    await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error('timed out');
}

describe('src/main/ask/ask-endpoint.ts', () => {
  let home = '';
  let endpoint: AskEndpoint;
  let service: AskService;
  let prompts: ReturnType<typeof createConfirmQueue>;
  let ids = 0;
  const timers: { fn: () => void; ms: number }[] = [];

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-'));
    prompts = createConfirmQueue({
      openWindow: () => ({ isDestroyed: () => false, close: () => undefined }),
      logo: () => '',
      newToken: () => `win${String(++ids)}`,
      newPromptId: () => `prompt${String(++ids)}`,
      setTimer: ((fn: () => void, ms: number) => {
        const timer = { fn, ms };
        timers.push(timer);
        return timer;
      }) as never,
      clearTimer: () => undefined,
      now: () => 0,
    });
    service = createAskService({
      prompts,
      newToken: () => `run${String(++ids)}`,
      describe: () => ({
        groupId: 'g1',
        groupName: 'Back',
        label: 'acción Limpiar',
      }),
      defaultSecs: () => 60,
    });
    endpoint = createAskEndpoint({
      home,
      platform: process.platform,
      service,
      createServer: (onConnection) => net.createServer(onConnection),
      probe: () => Promise.resolve(false),
      writeToken: (file, token) => fs.writeFileSync(file, token),
      removeSocket: (file) => fs.rmSync(file, { force: true }),
      restrictSocket: () => undefined,
      newToken: () => 'external-token-0001',
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    });
    await endpoint.start();
  });

  afterEach(async () => {
    await endpoint.stop();
    fs.rmSync(home, { recursive: true, force: true });
    timers.length = 0;
  });

  function ask(
    argv: string[],
    env: Record<string, string> = {},
  ): { done: Promise<Run> } {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const out = collect(stdout);
    const err = collect(stderr);
    const done = new Promise<Run>((resolve) => {
      void runAsk({
        argv,
        env: { DEVBAR_ASK_HOME: home, ...env },
        platform: process.platform,
        userHome: os.homedir(),
        pid: 4242,
        cwd: '/work',
        stdout,
        stderr,
        readFile: (file) => fs.readFileSync(file, 'utf8'),
        connect: connectSocket,
        exit: (code) => resolve({ code, stdout: out(), stderr: err() }),
      });
    });
    return { done };
  }

  it('writes the external token next to the socket', () => {
    expect(fs.readFileSync(askTokenPath(home, process.platform), 'utf8')).toBe(
      tokenFileContent('external-token-0001', endpoint.socketPath),
    );
  });

  it('shows an external question as unverified and returns the choice', async () => {
    const { done } = ask([
      'ask',
      'choice',
      'Entorno',
      '--option',
      'dev',
      '--option',
      'prod',
      '--from',
      'browser-recoder',
    ]);
    await until(() => prompts.prompts().length === 1);
    const [pending] = prompts.prompts();
    expect(pending?.kind).toBe('choice');
    expect(pending?.meta).toMatchObject({
      source: 'process_ask',
      verified: false,
      runOrigin: null,
    });
    expect(
      prompts.answerPrompt(
        pending?.id ?? '',
        { decision: 'confirm', value: 'prod' },
        { kind: 'user' },
      ),
    ).toBe('applied');
    await expect(done).resolves.toEqual({
      code: 0,
      stdout: 'prod\n',
      stderr: '',
    });
  });

  it('prints {answer, outcome, answeredBy} with --json and exits 1 on cancel', async () => {
    const { done } = ask(['ask', 'confirm', '¿Seguro?', '--json']);
    await until(() => prompts.prompts().length === 1);
    prompts.answerPrompt(
      prompts.prompts()[0]?.id ?? '',
      { decision: 'cancel' },
      {
        kind: 'client',
        clientId: 'c1',
        clientName: 'Claude Code',
        reason: 'no hace falta',
      },
    );
    const run = await done;
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toEqual({
      answer: 'cancel',
      outcome: 'cancelled',
      answeredBy: 'assistant',
    });
  });

  it('exits 2 and prints the default when the question times out', async () => {
    const { done } = ask([
      'ask',
      'text',
      'Rama',
      '--default',
      'main',
      '--timeout',
      '5',
    ]);
    await until(() => timers.some((t) => t.ms === 5000));
    timers.find((t) => t.ms === 5000)?.fn();
    await expect(done).resolves.toEqual({
      code: 2,
      stdout: 'main\n',
      stderr: '',
    });
  });

  it('trusts a run token and names the run it belongs to', async () => {
    const run = service.issue('g1::a1', SCHEDULE_ORIGIN);
    const { done } = ask(['ask', 'confirm', '¿Limpiar?'], {
      DEVBAR_ASK_ENDPOINT: endpoint.socketPath,
      DEVBAR_ASK_TOKEN: run.token,
    });
    await until(() => prompts.prompts().length === 1);
    expect(prompts.prompts()[0]?.meta).toMatchObject({
      verified: true,
      groupId: 'g1',
      runOrigin: SCHEDULE_ORIGIN,
    });
    run.release();
    await expect(done).resolves.toMatchObject({ code: 1, stdout: 'cancel\n' });
    expect(prompts.prompts()).toEqual([]);
  });

  it('refuses a token it does not know when there is no outside door', async () => {
    const { done } = ask(['ask', 'confirm', '¿Sí?'], {
      DEVBAR_ASK_ENDPOINT: endpoint.socketPath,
      DEVBAR_ASK_TOKEN: 'forged',
      DEVBAR_ASK_HOME: path.join(home, 'missing'),
    });
    const run = await done;
    expect(run.code).toBe(3);
    expect(run.stderr).toContain('Token no válido');
    expect(prompts.prompts()).toEqual([]);
  });

  it('asks as an outside process when the run’s endpoint is gone', async () => {
    const { done } = ask(['ask', 'confirm', '¿Sí?'], {
      DEVBAR_ASK_ENDPOINT: path.join(home, 'gone.sock'),
      DEVBAR_ASK_TOKEN: 'old',
    });
    await until(() => prompts.prompts().length === 1);
    expect(prompts.prompts()[0]?.meta).toMatchObject({ verified: false });
    prompts.answerPrompt(
      prompts.prompts()[0]?.id ?? '',
      { decision: 'cancel' },
      { kind: 'user' },
    );
    await expect(done).resolves.toMatchObject({ code: 1 });
  });

  it('asks as an outside process once the run that set its token has ended', async () => {
    const { done } = ask(['ask', 'confirm', '¿Sí?'], {
      DEVBAR_ASK_ENDPOINT: endpoint.socketPath,
      DEVBAR_ASK_TOKEN: 'released',
    });
    await until(() => prompts.prompts().length === 1);
    expect(prompts.prompts()[0]?.meta).toMatchObject({ verified: false });
    prompts.answerPrompt(
      prompts.prompts()[0]?.id ?? '',
      { decision: 'confirm' },
      { kind: 'user' },
    );
    await expect(done).resolves.toMatchObject({ code: 0 });
  });

  it('cancels the question when the asking process goes away', async () => {
    const socket = await connectSocket(endpoint.socketPath);
    socket.write(
      JSON.stringify({
        devbarAsk: 1,
        token: 'external-token-0001',
        kind: 'confirm',
        title: '¿Sí?',
        pid: 1,
        cwd: '/',
      }) + '\n',
    );
    await until(() => prompts.prompts().length === 1);
    socket.destroy();
    await until(() => prompts.prompts().length === 0);
    expect(prompts.prompts()).toEqual([]);
  });

  it('exits 3 when DevBar is not listening, and 4 on a usage error', async () => {
    await endpoint.stop();
    const unreachable = await ask(['ask', 'confirm', '¿Sí?']).done;
    expect(unreachable.code).toBe(3);
    const usage = await ask(['ask', 'confirm']).done;
    expect(usage.code).toBe(4);
  });

  it('answers a JS caller through the library, like browser-recoder would', async () => {
    const result = askDevBar(
      {
        kind: 'confirm',
        title: 'https://ejemplo.com quiere usar la cámara',
        from: 'browser-recoder',
        timeoutSecs: 30,
      },
      { env: { DEVBAR_ASK_HOME: home } },
    );
    await until(() => prompts.prompts().length === 1);
    prompts.answerPrompt(
      prompts.prompts()[0]?.id ?? '',
      { decision: 'confirm' },
      { kind: 'user' },
    );
    await expect(result).resolves.toEqual({
      outcome: 'answered',
      answer: 'confirm',
      answeredBy: 'user',
    });
  });

  it('refuses a malformed question before calling, and says when DevBar is away', async () => {
    await expect(
      askDevBar({ kind: 'choice', title: 'E', options: ['a'] }),
    ).rejects.toBeInstanceOf(AskUsageError);
    await expect(
      askDevBar({ kind: 'text', title: 'R', timeoutSecs: 0 }),
    ).rejects.toThrow('timeoutSecs');
    await endpoint.stop();
    await expect(
      askDevBar(
        { kind: 'confirm', title: '¿Sí?' },
        { env: { DEVBAR_ASK_HOME: home } },
      ),
    ).resolves.toEqual({
      outcome: 'unavailable',
    });
  });
});
