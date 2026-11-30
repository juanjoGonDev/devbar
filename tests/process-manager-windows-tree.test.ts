import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { Group, GlobalSettings } from '../src/domain-types.js';
import { ProcessManager } from '../src/process-manager.js';
import { windowsTool } from '../src/path-helper.js';
import {
  descendantsOf,
  parsePidTable,
  WINDOWS_PID_TABLE_ARGS,
} from '../src/ports/socket-parsers.js';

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

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'Tree test',
  path: process.cwd(),
  env: [],
  commands: [{ id: 'c1', name: 'Ping', command: COMMAND, env: [] }],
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

/** The tree below `root` right now, root included. */
function tree(root: number): number[] {
  const table = parsePidTable(
    execFileSync(windowsTool('powershell.exe'), WINDOWS_PID_TABLE_ARGS, {
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  return [...descendantsOf(root, table)];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the service has its tree up: root, both pings and the node. */
async function startedTree(pm: ProcessManager, id: string): Promise<number[]> {
  pm.start(id);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const root = pm.getState(id).child?.pid;
    if (root !== undefined) {
      const pids = tree(root);
      if (pids.length >= 4) return pids;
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
    });

    it('leaves no process of the tree behind after stop()', async () => {
      const pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      leftover = await startedTree(pm, id);
      await pm.stop(id);
      expect(await gone(leftover)).toEqual([]);
    }, 30_000);

    it('leaves no process of the tree behind after forceKillAll()', async () => {
      const pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      leftover = await startedTree(pm, id);
      pm.forceKillAll();
      expect(await gone(leftover)).toEqual([]);
    }, 30_000);
  },
);
