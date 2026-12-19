import { afterEach, describe, expect, it } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';
import { normalizeGroup } from '../src/groups-model.js';
import { ProcessManager } from '../src/process-manager.js';
import { loadPty } from '../src/process/pty-loader.js';
import { extractLogPorts } from '../src/ports/log-urls.js';
import { STOP_GRACE_MS } from '../src/process/spawn.js';
import { stripAnsi } from '../src/process/log-filters.js';

const CMD = makeCommandId('g1', 'c1');
const posix = process.platform !== 'win32';

function setup(command: string, extra: Record<string, unknown> = {}) {
  const group: Group = normalizeGroup({
    id: 'g1',
    name: 'G',
    path: process.cwd(),
    env: [],
    commands: [{ id: 'c1', name: 'Dev', command, env: [], ...extra }],
  });
  return new ProcessManager({
    getGroup: (id: string) => (id === 'g1' ? group : null),
    listGroups: () => [group],
    getGlobalSettings: () =>
      ({ interactiveTerminal: true, maxLogLines: 1000 }) as GlobalSettings,
  });
}

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const text = (pm: ProcessManager): string[] =>
  pm.getLogs(CMD).map((entry) => entry.line);

const plain = (pm: ProcessManager): string[] => text(pm).map(stripAnsi);

describe('src/process-manager.ts — a real pseudo-terminal', () => {
  const managers: ProcessManager[] = [];
  afterEach(async () => {
    for (const pm of managers.splice(0)) await pm.stopAll();
  });

  it('loads node-pty for this platform', () => {
    expect(loadPty()).not.toBeNull();
  });

  it('gives the command a terminal, so tools that check for one behave interactively', async () => {
    const pm = setup(
      `node -e "console.log('tty=' + String(process.stdout.isTTY))"`,
    );
    managers.push(pm);
    pm.start(CMD);
    await until(() => pm.getState(CMD).status !== 'running');
    expect(plain(pm), JSON.stringify(text(pm))).toContain('tty=true');
    expect(text(pm).some((line) => line.includes('no disponible'))).toBe(false);
  });

  it('counts errors by pattern even though stderr shares the terminal', async () => {
    const pm = setup(
      `node -e "console.error('ERROR: boom'); console.log('warning: careful'); process.exit(2)"`,
    );
    managers.push(pm);
    pm.start(CMD);
    await until(() => pm.getState(CMD).status !== 'running');
    const state = pm.getState(CMD);
    expect(state.errorCount).toBe(1);
    expect(state.warnCount).toBe(1);
    expect(state.lastError).toBe('exited with code 2');
    expect(text(pm).at(-1)).toBe('■ exited with code 2');
  });

  it('keeps a silenced pattern from counting', async () => {
    const pm = setup(
      `node -e "console.error('ERROR: known flake'); console.error('ERROR: real')"`,
      {
        silencedPatterns: { warn: [], error: ['known flake'] },
      },
    );
    managers.push(pm);
    pm.start(CMD);
    await until(() => pm.getState(CMD).status !== 'running');
    expect(pm.getState(CMD).errorCount).toBe(1);
    const flake = pm
      .getLogs(CMD)
      .find((entry) => stripAnsi(entry.line).startsWith('ERROR: known flake'));
    expect(flake, JSON.stringify(text(pm))).toMatchObject({
      silenced: true,
      level: null,
      originalLevel: 'error',
    });
  });

  it.skipIf(!posix)(
    'drops cursor codes but keeps colours in the lines',
    async () => {
      const pm = setup(`printf '\\033[?25l\\033[32mready\\033[0m\\033[K\\n'`);
      managers.push(pm);
      pm.start(CMD);
      await until(() => pm.getState(CMD).status !== 'running');
      expect(text(pm)).toContain('\x1b[32mready\x1b[0m');
    },
  );

  it('stops a long-running service and its children', async () => {
    const pm = setup(`node -e "setInterval(() => console.log('tick'), 100)"`);
    managers.push(pm);
    pm.start(CMD);
    await until(() => plain(pm).includes('tick'));
    const result = await pm.stop(CMD);
    expect(result.ok).toBe(true);
    expect(pm.getState(CMD).status).toBe('stopped');
    expect(pm.getState(CMD).lastError).toBeNull();
    expect(text(pm).at(-1)).toMatch(/^■ stopped/);
  });

  it.skipIf(!posix)(
    'stops every process of a compound command gracefully, not only the shell',
    async () => {
      const marker = `devbar-pty-${process.pid}-${Date.now()}`;
      const pm = setup(
        `node -e "setInterval(() => console.log('${marker}'), 100)" | cat`,
      );
      managers.push(pm);
      pm.start(CMD);
      await until(() => text(pm).includes(marker));
      const started = Date.now();
      const result = await pm.stop(CMD);
      expect(result.ok).toBe(true);
      expect(Date.now() - started).toBeLessThan(STOP_GRACE_MS);
      const { execFileSync } = await import('node:child_process');
      const survivors = execFileSync('ps', ['-eo', 'args'])
        .toString()
        .split('\n')
        .filter((line) => line.includes(marker) && line.startsWith('node'));
      expect(survivors).toEqual([]);
    },
  );

  it.skipIf(!posix)(
    'still finds the port a dev server announces in colour',
    async () => {
      const pm = setup(
        `printf '  \\033[32m➜\\033[39m  Local:   \\033[36mhttp://localhost:\\033[1m5173\\033[22m/\\033[39m\\n'`,
      );
      managers.push(pm);
      pm.start(CMD);
      await until(() => pm.getState(CMD).status !== 'running');
      const announced = pm
        .getLogs(CMD)
        .find(
          (entry) => entry.stream !== 'sys' && entry.line.includes('Local:'),
        )?.line;
      expect(announced).toBeDefined();
      expect(extractLogPorts(announced ?? '').map((hit) => hit.port)).toEqual([
        5173,
      ]);
    },
  );

  it.skipIf(!posix)(
    'counts a coloured error once and tells the phone the clean line',
    async () => {
      const pm = setup(
        `printf '\\033[31mERROR\\033[39m: boom\\033[K\\n\\033[33mwarning\\033[39m: careful\\n'`,
      );
      managers.push(pm);
      const streamed: string[] = [];
      pm.on('log', ({ id, entry }) => {
        if (id === CMD && entry.stream !== 'sys') streamed.push(entry.line);
      });
      pm.start(CMD);
      await until(() => pm.getState(CMD).status !== 'running');
      expect(pm.getState(CMD).errorCount).toBe(1);
      expect(pm.getState(CMD).warnCount).toBe(1);
      expect(streamed).toEqual([
        '\x1b[31mERROR\x1b[39m: boom',
        '\x1b[33mwarning\x1b[39m: careful',
      ]);
    },
  );

  it('lets the user answer a real prompt through the terminal', async () => {
    const pm = setup(
      `node -e "require('readline').createInterface({input: process.stdin, output: process.stdout}).question('Continue? ', (a) => { console.log('got ' + a); process.exit(0); })"`,
    );
    managers.push(pm);
    pm.start(CMD);
    await until(() => pm.terminal.snapshot(CMD).data.includes('Continue?'));
    expect(pm.terminal.write(CMD, 'yes\r')).toBe(true);
    await until(() => pm.getState(CMD).status !== 'running');
    expect(text(pm).some((line) => line.endsWith('got yes'))).toBe(true);
    expect(pm.terminal.snapshot(CMD).live).toBe(false);
  });

  it.skipIf(!posix)(
    'keeps one line for a progress bar that redraws itself',
    async () => {
      const pm = setup(`printf 'build 10%%\\rbuild 50%%\\rbuild 100%%\\n'`);
      managers.push(pm);
      pm.start(CMD);
      await until(() => pm.getState(CMD).status !== 'running');
      const builds = pm
        .getLogs(CMD)
        .filter((entry) => entry.stream !== 'sys')
        .map((entry) => entry.line);
      expect(builds).toEqual(['build 100%']);
    },
  );

  it('keeps the classic pipes when the command opts out', async () => {
    const pm = setup(
      `node -e "console.log('tty=' + String(process.stdout.isTTY))"`,
      { terminal: 'pipe' },
    );
    managers.push(pm);
    pm.start(CMD);
    await until(() => pm.getState(CMD).status !== 'running');
    expect(text(pm)).toContain('tty=undefined');
  });
});
