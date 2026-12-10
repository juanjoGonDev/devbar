import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  askFor,
  askOptions,
  withAsk,
  type AskApp,
} from '../src/main/ask/ask-wiring.js';
import { askTokenPath } from '../src/ask/protocol.js';
import { connectSocket } from '../src/mcp/bridge.js';
import { SpawnOrigins } from '../src/process/spawn-origins.js';
import { USER_ORIGIN } from '../src/run-origin.js';
import type { AskInput } from '../src/main/prompt-model.js';

const isWin = process.platform === 'win32';

describe('src/main/ask/ask-wiring.ts', () => {
  let appHome = '';
  let app: AskApp | null = null;
  const asked: AskInput[] = [];
  const cancelled: string[] = [];
  const logs: string[] = [];
  const spawnOrigins = new SpawnOrigins();

  beforeEach(() => {
    appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-wiring-'));
    asked.length = 0;
    cancelled.length = 0;
    logs.length = 0;
  });
  afterEach(async () => {
    await app?.stop();
    app = null;
    fs.rmSync(appHome, { recursive: true, force: true });
  });

  function start(home = appHome) {
    app = askFor({
      appHome: home,
      mainDir: '/app/build/src',
      execPath: '/app/DevBar',
      platform: process.platform,
      prompts: {
        ask: (input) => {
          asked.push(input);
          return {
            id: `p${String(asked.length)}`,
            outcome: new Promise(() => undefined),
          };
        },
        cancelPrompt: (id) => {
          cancelled.push(id);
          return true;
        },
      },
      askTimeoutSecs: () => undefined,
      processManager: {
        spawnOrigins,
        resolveTarget: () =>
          ({
            kind: 'action',
            group: { id: 'g1', name: 'Back' },
            target: { name: 'Limpiar' },
          }) as never,
      },
      log: (message) => logs.push(message),
    });
    return app.start();
  }

  it('writes the shim and the token, and hands every run its own token', async () => {
    await start();
    const shim = path.join(
      appHome,
      'ask',
      'bin',
      isWin ? 'devbar.cmd' : 'devbar',
    );
    expect(fs.readFileSync(shim, 'utf8')).toContain(
      path.join('/app/build/src', 'ask', 'cli.js'),
    );
    expect(
      fs.readFileSync(
        askTokenPath(path.join(appHome, 'ask'), process.platform),
        'utf8',
      ),
    ).not.toBe('');
    const extras = spawnOrigins.extrasFor('g1::a1', USER_ORIGIN);
    expect(extras.pathDir).toBe(path.join(appHome, 'ask', 'bin'));
    expect(extras.env.DEVBAR_ASK_TOKEN).toMatch(/^[\w-]{40,}$/);
    expect(extras.env.DEVBAR_ASK_ENDPOINT).toBeTruthy();

    const socket = await connectSocket(extras.env.DEVBAR_ASK_ENDPOINT ?? '');
    socket.write(
      JSON.stringify({
        devbarAsk: 1,
        token: extras.env.DEVBAR_ASK_TOKEN,
        kind: 'confirm',
        title: '¿Limpiar?',
        pid: 1,
        cwd: '/',
      }) + '\n',
    );
    for (let i = 0; i < 100 && asked.length === 0; i += 1)
      await new Promise((r) => setTimeout(r, 5));
    expect(asked[0]).toMatchObject({
      name: 'acción Limpiar',
      groupName: 'Back',
      secs: 60,
      meta: { verified: true, groupId: 'g1' },
    });
    extras.release?.();
    expect(cancelled).toEqual(['p1']);
    socket.destroy();
  });

  it('links runs DevBar restores before the channel has finished opening', async () => {
    const opening = start();
    const early = spawnOrigins.extrasFor('g1::a1', USER_ORIGIN);
    expect(early.env.DEVBAR_ASK_TOKEN).toMatch(/^[\w-]{40,}$/);
    expect(early.pathDir).toBe(path.join(appHome, 'ask', 'bin'));
    await opening;
    early.release?.();
  });

  it('stops handing out tokens once stopped', async () => {
    await start();
    await app?.stop();
    expect(spawnOrigins.extrasFor('g1::a1', USER_ORIGIN)).toEqual({ env: {} });
  });

  it('logs and leaves runs alone when the channel cannot open', async () => {
    const blocker = path.join(appHome, 'file');
    fs.writeFileSync(blocker, '');
    await start(blocker);
    expect(logs[0]).toContain('no se pudo abrir el canal de preguntas');
    expect(spawnOrigins.extrasFor('g1::a1', USER_ORIGIN)).toEqual({ env: {} });
  });

  it('starts and shuts down alongside the MCP control', async () => {
    const calls: string[] = [];
    const control = withAsk(
      {
        startIfEnabled: () => {
          calls.push('mcp:start');
          return Promise.resolve();
        },
        shutdown: () => {
          calls.push('mcp:shutdown');
          return Promise.resolve();
        },
      },
      {
        start: () => {
          calls.push('ask:start');
          return Promise.resolve();
        },
        stop: () => {
          calls.push('ask:stop');
          return Promise.resolve();
        },
      },
    );
    await control.startIfEnabled();
    await control.shutdown();
    expect(calls).toEqual([
      'ask:start',
      'mcp:start',
      'ask:stop',
      'mcp:shutdown',
    ]);
  });

  it('reads the default timeout from the MCP settings', () => {
    const options = askOptions(
      {
        confirms: {
          ask: () => ({
            id: 'x',
            outcome: Promise.resolve({ decision: 'cancel' }),
          }),
          cancelPrompt: () => true,
        },
        configStore: {
          getGlobalSettings: () => ({ mcp: { askDefaultTimeoutSecs: 90 } }),
        },
        processManager: { spawnOrigins, resolveTarget: () => null },
      },
      '/home',
      '/main',
    );
    expect(options).toMatchObject({ appHome: '/home', mainDir: '/main' });
    expect(options.askTimeoutSecs()).toBe(90);
  });
});
