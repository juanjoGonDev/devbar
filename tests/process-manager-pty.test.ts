import { afterEach, describe, expect, it } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';
import { normalizeGroup } from '../src/groups-model.js';
import { ProcessManager } from '../src/process-manager.js';
import { fakePtyModule } from './helpers/fake-pty.js';

const CMD = makeCommandId('g1', 'c1');
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

function setup(
  options: {
    terminal?: 'pty' | 'pipe';
    interactive?: boolean;
    module?: boolean;
  } = {},
) {
  const group: Group = normalizeGroup({
    id: 'g1',
    name: 'G',
    path: process.cwd(),
    env: [],
    commands: [
      {
        id: 'c1',
        name: 'Dev',
        command: 'echo devbar-pipe-run',
        env: [],
        ...(options.terminal ? { terminal: options.terminal } : {}),
      },
    ],
  });
  const pm = new ProcessManager({
    getGroup: (id: string) => (id === 'g1' ? group : null),
    listGroups: () => [group],
    getGlobalSettings: () =>
      ({
        interactiveTerminal: options.interactive ?? true,
        maxLogLines: 1000,
      }) as GlobalSettings,
  });
  const module = fakePtyModule();
  pm.loadPty = () => (options.module === false ? null : module);
  return { pm, module };
}

const lines = (pm: ProcessManager): string[] =>
  pm.getLogs(CMD).map((e) => e.line);

describe('src/process-manager.ts — interactive terminal', () => {
  const managers: ProcessManager[] = [];
  afterEach(async () => {
    for (const pm of managers.splice(0)) await pm.stopAll();
  });

  it('runs a command in a terminal and reads its lines without cursor codes', async () => {
    const { pm, module } = setup();
    managers.push(pm);
    expect(pm.start(CMD)).toEqual({ ok: true });
    const pty = module.spawned[0];
    expect(pty).toBeDefined();
    pty?.emit('\x1b[?25l\x1b[31mERROR: boom\x1b[0m\r\n');
    pty?.emit('ready\x1b[K\r\n');
    await tick();
    const entries = pm.getLogs(CMD).slice(1);
    expect(entries.map((e) => [e.line, e.level])).toEqual([
      ['\x1b[31mERROR: boom\x1b[0m', 'error'],
      ['ready', null],
    ]);
    expect(pm.getState(CMD).errorCount).toBe(1);
    pty?.exit(0);
    await tick();
    expect(pm.getState(CMD).status).toBe('stopped');
    expect(lines(pm).at(-1)).toBe('■ exited with code 0');
  });

  it('feeds the raw terminal output to the logs window and takes keystrokes back', async () => {
    const { pm, module } = setup();
    managers.push(pm);
    const pushed: { id: string; data: string; end: number }[] = [];
    pm.on('terminal', (chunk) => pushed.push(chunk));
    pm.start(CMD);
    const pty = module.spawned[0];
    pty?.emit('\x1b[2J? Continue (y/n) ');
    expect(pushed).toEqual([
      { id: CMD, data: '\x1b[2J? Continue (y/n) ', end: 21, run: 1 },
    ]);
    expect(pm.terminal.snapshot(CMD)).toMatchObject({
      interactive: true,
      live: true,
      data: '\x1b[2J? Continue (y/n) ',
    });
    expect(pm.terminal.write(CMD, 'y\r')).toBe(true);
    expect(pty?.written).toEqual(['y\r']);
    pty?.exit(0);
    await tick();
    expect(pm.terminal.snapshot(CMD).live).toBe(false);
    await pm.stopAll();
    expect(pm.terminal.snapshot(CMD).interactive).toBe(false);
  });

  it('offers no terminal for a run on the classic pipes', async () => {
    const { pm } = setup({ terminal: 'pipe' });
    managers.push(pm);
    pm.start(CMD);
    expect(pm.terminal.snapshot(CMD).interactive).toBe(false);
    await tick();
  });

  it('keeps the classic pipes for an item that opts out', async () => {
    const { pm, module } = setup({ terminal: 'pipe' });
    managers.push(pm);
    pm.start(CMD);
    for (let i = 0; i < 100 && pm.getState(CMD).status === 'running'; i += 1)
      await tick();
    expect(module.spawned).toEqual([]);
    expect(lines(pm).some((line) => line.includes('devbar-pipe-run'))).toBe(
      true,
    );
  });

  it('follows the global setting when the item does not choose', async () => {
    const { pm, module } = setup({ interactive: false });
    managers.push(pm);
    pm.start(CMD);
    for (let i = 0; i < 100 && pm.getState(CMD).status === 'running'; i += 1)
      await tick();
    expect(module.spawned).toEqual([]);
  });

  it('falls back to pipes, and says so, when the terminal cannot load', async () => {
    const { pm } = setup({ module: false });
    managers.push(pm);
    pm.start(CMD);
    for (let i = 0; i < 100 && pm.getState(CMD).status === 'running'; i += 1)
      await tick();
    expect(lines(pm)).toContain(
      'Terminal interactiva no disponible: se usa el modo clásico',
    );
    expect(lines(pm).some((line) => line.includes('devbar-pipe-run'))).toBe(
      true,
    );
  });
});
