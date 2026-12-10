import { afterEach, describe, expect, it } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';
import { normalizeGroup } from '../src/groups-model.js';
import { ProcessManager } from '../src/process-manager.js';
import { loadPty } from '../src/process/pty-loader.js';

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

describe.skipIf(!posix)(
  'src/process-manager.ts — a real pseudo-terminal',
  () => {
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
      expect(text(pm)).toContain('tty=true');
      expect(text(pm).some((line) => line.includes('no disponible'))).toBe(
        false,
      );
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
        .find((entry) => entry.line.startsWith('ERROR: known flake'));
      expect(flake).toMatchObject({
        silenced: true,
        level: null,
        originalLevel: 'error',
      });
    });

    it('drops cursor codes but keeps colours in the lines', async () => {
      const pm = setup(`printf '\\033[?25l\\033[32mready\\033[0m\\033[K\\n'`);
      managers.push(pm);
      pm.start(CMD);
      await until(() => pm.getState(CMD).status !== 'running');
      expect(text(pm)).toContain('\x1b[32mready\x1b[0m');
    });

    it('stops a long-running service and its children', async () => {
      const pm = setup(`node -e "setInterval(() => console.log('tick'), 100)"`);
      managers.push(pm);
      pm.start(CMD);
      await until(() => text(pm).includes('tick'));
      const result = await pm.stop(CMD);
      expect(result.ok).toBe(true);
      expect(pm.getState(CMD).status).toBe('stopped');
    });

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
  },
);
