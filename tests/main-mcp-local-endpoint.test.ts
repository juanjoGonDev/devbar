import { createConfirmQueue } from '../src/main/confirm-queue.js';
import { DEFAULT_MCP_SETTINGS } from './helpers/mcp-fakes.js';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

vi.mock('electron', () => {
  const app = { isPackaged: false, getPath: () => os.tmpdir() };
  return { app, default: { app } };
});

import { createAuditLog } from '../src/main/mcp/audit-log.js';
import { createClientStore } from '../src/main/mcp/client-store.js';
import { createConfirmDesk } from '../src/main/mcp/confirm-desk.js';
import { createConfigChanges } from '../src/main/mcp/config-changes.js';
import { localEndpoint } from '../src/main/mcp/local-endpoint.js';
import { SocketTransport } from '../src/main/mcp/socket-transport.js';
import { helloLine, mcpSocketPath, mcpTokenPath } from '../src/mcp/endpoint.js';
import { fakeConfigPort, fakeRuntime } from './helpers/mcp-fakes.js';

/**
 * The whole local path on a real Unix socket in a temp folder (no network):
 * the endpoint the app opens, the hello the bridge sends, and an MCP client
 * on the other end. POSIX only — the Windows named pipe has its own name.
 */

const dirs: string[] = [];
const posix = process.platform !== 'win32';

function core(temporaryList?: unknown[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dbm-'));
  dirs.push(home);
  if (temporaryList)
    fs.writeFileSync(
      path.join(home, 'temporary.json'),
      JSON.stringify(temporaryList),
    );
  const app = fakeRuntime();
  const timers = {
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (h: unknown) => clearTimeout(h as NodeJS.Timeout),
  };
  return {
    home,
    app,
    changes: createConfigChanges(fakeConfigPort(app)),
    proposeReport: () => true,
    temporaryChanged: () => undefined,
    clients: createClientStore({
      read: () => undefined,
      write: () => undefined,
      now: () => Date.now(),
      newId: () => 'c1',
      ...timers,
    }),
    audit: createAuditLog({
      load: () => null,
      append: () => undefined,
      rewrite: () => undefined,
      now: () => Date.now(),
      newId: () => String(Math.random()),
      retentionDays: () => 30,
      published: () => undefined,
      refreshed: () => undefined,
    }),
    desk: createConfirmDesk({
      now: () => Date.now(),
      newId: () => 'r1',
      ...timers,
      requested: () => undefined,
      closed: () => undefined,
    }),
    prompts: createConfirmQueue({
      openWindow: () => ({ isDestroyed: () => false, close: () => undefined }),
      logo: () => '',
    }),
    settings: () => DEFAULT_MCP_SETTINGS,
    presence: { opened: () => undefined, closed: () => undefined },
  };
}

function connect(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

describe('src/main/mcp/local-endpoint.ts', () => {
  afterEach(() => {
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  it.runIf(posix)(
    'serves MCP to a client that presents the token, owner-only',
    async () => {
      const parts = core();
      const endpoint = localEndpoint(parts, fakeRuntime(), '0.12.0');
      await endpoint.start();
      const socketPath = mcpSocketPath(parts.home, process.platform);
      const tokenPath = mcpTokenPath(parts.home, process.platform);
      expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(tokenPath).mode & 0o777).toBe(0o600);

      const socket = await connect(socketPath);
      socket.write(helloLine(fs.readFileSync(tokenPath, 'utf8')));
      const client = new Client({ name: 'claude-code', version: '1' });
      await client.connect(new SocketTransport(socket));

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['devbar_access']);
      expect(parts.clients.list()[0]?.status).toBe('pending');

      await client.close();
      await endpoint.stop();
      expect(fs.existsSync(socketPath)).toBe(false);
    },
  );

  it.runIf(posix)('hangs up on a connection with the wrong token', async () => {
    const parts = core();
    const endpoint = localEndpoint(parts, fakeRuntime(), '0.12.0');
    await endpoint.start();

    const socket = await connect(mcpSocketPath(parts.home, process.platform));
    const closed = new Promise<void>((resolve) =>
      socket.once('close', () => resolve()),
    );
    socket.write(helloLine('not-the-token'));

    await expect(closed).resolves.toBeUndefined();
    await endpoint.stop();
  });

  describe('what assistants made temporary', () => {
    const left = () => [
      {
        slice: { kind: 'command', groupId: 'back', id: 'normal' },
        session: 's1',
        clientId: 'c1',
        clientName: 'Claude Code',
        until: 'devbar_closes',
      },
      {
        slice: { kind: 'command', groupId: 'front', id: 'vite' },
        session: 's1',
        clientId: 'c1',
        clientName: 'Claude Code',
        until: 'after_time',
        dueAt: Date.now() + 3_600_000,
      },
    ];
    const commands = (parts: ReturnType<typeof core>) =>
      parts.app.groups.flatMap((g) => g.commands.map((c) => c.id));

    it.runIf(posix)(
      'removes nothing when MCP is switched off and on again',
      async () => {
        const parts = core(left());
        const endpoint = localEndpoint(parts, fakeRuntime(), '0.12.0');

        await endpoint.start();
        await endpoint.stop();
        await endpoint.start();
        await endpoint.stop();

        expect(commands(parts)).toEqual(['normal', 'vite']);
        expect(endpoint.temporary.list()).toHaveLength(2);
      },
    );

    it.runIf(posix)(
      'waits, when it stops, for a session that hung up to remove what ends with it',
      async () => {
        const parts = core();
        const endpoint = localEndpoint(parts, parts.app, '0.12.0');
        await endpoint.start();
        const tokenPath = mcpTokenPath(parts.home, process.platform);
        const socket = await connect(
          mcpSocketPath(parts.home, process.platform),
        );
        socket.write(helloLine(fs.readFileSync(tokenPath, 'utf8')));
        const client = new Client({ name: 'claude-code', version: '1' });
        await client.connect(new SocketTransport(socket));
        await client.listTools();
        parts.clients.approve(parts.clients.list()[0]?.id ?? '', {
          config: true,
        });
        const creating = client.callTool({
          name: 'create_command',
          arguments: {
            group: 'Back',
            name: 'Scratch',
            command: 'echo hi',
            temporary: true,
            temporary_until: 'session_ends',
          },
        });
        await vi.waitFor(() => expect(parts.desk.pending()).toHaveLength(1));
        parts.desk.answer(parts.desk.pending()[0]?.id ?? '', 'apply');
        await creating;
        expect(endpoint.temporary.list()).toHaveLength(1);
        // Its removal holds until released: the session is still closing.
        const { port } = parts.changes;
        const invoke = port.invoke.bind(port);
        let release = (): void => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let removing = false;
        vi.spyOn(port, 'invoke').mockImplementation(async (channel, data) => {
          if (channel === 'commands:delete') {
            removing = true;
            await held;
          }
          return invoke(channel, data);
        });

        await client.close();
        await vi.waitFor(() => expect(removing).toBe(true));
        const events: string[] = [];
        const stopping = endpoint.stop().then(() => events.push('stopped'));
        await new Promise((resolve) => setTimeout(resolve, 50));
        events.push('released');
        release();
        await stopping;

        expect(events).toEqual(['released', 'stopped']);
        expect(commands(parts)).toEqual(['normal', 'vite']);
        expect(endpoint.temporary.list()).toEqual([]);
      },
    );

    it('removes, at launch and MCP off, only what a previous run left behind', async () => {
      const parts = core(left());
      const endpoint = localEndpoint(parts, fakeRuntime(), '0.12.0');

      await endpoint.temporary.launch();
      await endpoint.temporary.quit();

      expect(commands(parts)).toEqual(['vite']);
      expect(
        JSON.parse(
          fs.readFileSync(path.join(parts.home, 'temporary.json'), 'utf8'),
        ),
      ).toEqual([expect.objectContaining({ until: 'after_time' })]);
    });
  });
});
