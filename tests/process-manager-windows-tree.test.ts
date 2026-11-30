import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { Group, GlobalSettings } from '../src/domain-types.js';
import { ProcessManager } from '../src/process-manager.js';
import { windowsTool } from '../src/path-helper.js';
import { descendantsOf, parsePidTable } from '../src/ports/socket-parsers.js';

/**
 * Windows only (the CI Windows step runs it): a real `cmd /c` service with a
 * `start /b` ping and a `start /b` node that IGNORES Ctrl+C. The root may
 * well exit on Ctrl+C before them; neither a stop nor the session-end forced
 * stop may leave any process of the service behind — one would keep its
 * port. The service's job object is what reaches them all.
 */
const STUBBORN = "process.on('SIGINT',()=>{});setInterval(()=>{},1e6)";
const COMMAND = [
  'start /b ping -n 3600 127.0.0.1 >nul',
  `start /b "" "${process.execPath}" -e "${STUBBORN}"`,
  'ping -n 3600 127.0.0.1 >nul',
].join(' & ');

/** Where the graceful service writes that its Ctrl+C arrived. */
const MARKER = join(
  tmpdir(),
  `devbar-ctrl-c-${String(process.pid)}`,
).replaceAll('\\', '/');
const GRACEFUL = `"${process.execPath}" -e "process.on('SIGINT',()=>{require('fs').writeFileSync('${MARKER}','x');process.exit(0)});setInterval(()=>{},1e6)"`;

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'Tree test',
  path: process.cwd(),
  env: [],
  commands: [
    { id: 'c1', name: 'Ping', command: COMMAND, env: [] },
    { id: 'c2', name: 'Graceful', command: GRACEFUL, env: [] },
  ],
  actions: [],
  preScripts: [],
});

const store = {
  getGroup: (id: string) => (id === GROUP.id ? GROUP : null),
  listGroups: () => [GROUP],
  getGlobalSettings: () => ({}) as GlobalSettings,
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Windows' `pid ppid name` table. */
const NAMED_TABLE_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }',
];

/** The tree below `root` right now (root included), and its node.exe. */
function tree(root: number): { pids: number[]; node: number | null } {
  const stdout = execFileSync(windowsTool('powershell.exe'), NAMED_TABLE_ARGS, {
    encoding: 'utf8',
    windowsHide: true,
  });
  const pids = [...descendantsOf(root, parsePidTable(stdout))];
  const node = stdout
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find(
      ([pid, , name]) =>
        /^node\.exe$/i.test(name ?? '') && pids.includes(Number(pid)),
    )?.[0];
  return { pids, node: node === undefined ? null : Number(node) };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits until the service has its tree up — root, pings, and the node that
 * ignores Ctrl+C, found by its name — and answers it.
 */
async function startedTree(
  pm: ProcessManager,
  id: string,
): Promise<{ pids: number[]; node: number }> {
  pm.start(id);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const root = pm.getState(id).child?.pid;
    if (root !== undefined) {
      const { pids, node } = tree(root);
      if (node !== null && pids.length >= 4) return { pids, node };
    }
    await sleep(250);
  }
  throw new Error('the service tree never came up');
}

async function gone(pids: number[]): Promise<number[]> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !alive(pid))) return [];
    await sleep(250);
  }
  return pids.filter(alive);
}

describe.skipIf(process.platform !== 'win32')(
  'src/process-manager.ts — a Windows service tree',
  () => {
    let leftover: number[] = [];

    afterEach(() => {
      for (const pid of leftover)
        try {
          execFileSync(windowsTool('taskkill.exe'), [
            '/F',
            '/PID',
            String(pid),
          ]);
        } catch {
          // already gone
        }
      leftover = [];
      vi.restoreAllMocks();
    });

    afterAll(() => {
      rmSync(MARKER, { force: true });
    });

    it('stops a service with a real Ctrl+C it can handle, inside the grace', async () => {
      const warn = vi.spyOn(console, 'warn');
      const pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c2');
      pm.start(id);
      const deadline = Date.now() + 10_000;
      let root: number | undefined;
      // Up once its node runs: the SIGINT handler must be installed.
      while (Date.now() < deadline) {
        root = pm.getState(id).child?.pid;
        if (root !== undefined && tree(root).node !== null) break;
        await sleep(250);
      }
      if (root === undefined) throw new Error('the service never came up');
      leftover = tree(root).pids;
      await sleep(1_000); // node has run its first line by now
      await pm.stop(id);
      expect(existsSync(MARKER), 'the SIGINT handler ran').toBe(true);
      const missed = warn.mock.calls.filter((args) =>
        String(args[0]).includes('Ctrl+C did not reach'),
      );
      expect(missed).toEqual([]);
    }, 30_000);

    it('leaves no process of the tree behind after stop()', async () => {
      const pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      const { pids, node } = await startedTree(pm, id);
      leftover = pids;
      await pm.stop(id);
      // The node ignores Ctrl+C: only the service's job ends it.
      expect(await gone([node]), 'the Ctrl+C-proof node').toEqual([]);
      expect(await gone(pids)).toEqual([]);
    }, 30_000);

    it('leaves no process of the tree behind after forceKillAll()', async () => {
      const pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      const { pids, node } = await startedTree(pm, id);
      leftover = pids;
      pm.forceKillAll();
      expect(await gone([node]), 'the Ctrl+C-proof node').toEqual([]);
      expect(await gone(pids)).toEqual([]);
    }, 30_000);
  },
);
