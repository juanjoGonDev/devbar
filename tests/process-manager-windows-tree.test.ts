import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { Group, GlobalSettings } from '../src/domain-types.js';
import { ProcessManager } from '../src/process-manager.js';
import { windowsTool } from '../src/path-helper.js';
import {
  descendantsOf,
  descendantsSince,
  parsePidTable,
  parseProcessTable,
  WINDOWS_PID_TABLE_ARGS,
} from '../src/ports/socket-parsers.js';

/**
 * Windows only (the CI Windows step runs it): a real `cmd /c` service whose
 * `start /b` child IGNORES Ctrl+C and outlives the root — only the reap can
 * take it. Neither a stop nor the session-end forced stop may leave any
 * process of the tree behind: one would keep the service's port.
 */
const STUBBORN = "process.on('SIGINT',()=>{});setInterval(()=>{},1e6)";
const COMMAND = `start /b "" "${process.execPath}" -e "${STUBBORN}" & ping -n 3600 127.0.0.1 >nul`;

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

/** Windows' `pid ppid name` table. */
const NAMED_TABLE_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }',
];

/** The tree below `root` right now (root included): its ping and its node. */
function tree(root: number): { pids: number[]; workers: number[] } {
  const stdout = execFileSync(windowsTool('powershell.exe'), NAMED_TABLE_ARGS, {
    encoding: 'utf8',
    windowsHide: true,
  });
  const pids = [...descendantsOf(root, parsePidTable(stdout))];
  const named = (pattern: RegExp): number[] =>
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter(([, , name]) => pattern.test(name ?? ''))
      .map(([pid]) => Number(pid))
      .filter((pid) => pids.includes(pid));
  return {
    pids,
    workers: [...named(/^ping\.exe$/i), ...named(/^node\.exe$/i)],
  };
}

/** What the stop's own snapshot sees below `root`: the reap kills these. */
function snapshot(root: number): number[] {
  const table = parseProcessTable(
    execFileSync(windowsTool('powershell.exe'), WINDOWS_PID_TABLE_ARGS, {
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  return [...descendantsSince(root, table).keys()];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the service has its whole tree up: root, ping and node. */
async function startedTree(
  pm: ProcessManager,
  id: string,
): Promise<{ pids: number[]; workers: number[] }> {
  pm.start(id);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const root = pm.getState(id).child?.pid;
    if (root !== undefined) {
      const found = tree(root);
      if (found.workers.length >= 2) return found;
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
    let pm: ProcessManager | null = null;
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
      pm = null;
    });

    it('leaves no process of the tree behind after stop()', async () => {
      pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      const { pids, workers } = await startedTree(pm, id);
      leftover = pids;
      // The reap works from this table: an unreadable one would find nothing.
      const root = pm.getState(id).child?.pid ?? -1;
      expect(snapshot(root)).toEqual(expect.arrayContaining(workers));
      await pm.stop(id);
      // The node ignores Ctrl+C: only the reap could have ended it.
      expect(await gone(workers), 'a worker outlived the stop').toEqual([]);
      expect(await gone(pids)).toEqual([]);
    }, 30_000);

    it('leaves no process of the tree behind after forceKillAll()', async () => {
      pm = new ProcessManager(store);
      const id = makeCommandId('g1', 'c1');
      const { pids, workers } = await startedTree(pm, id);
      leftover = pids;
      // The reap works from this table: an unreadable one would find nothing.
      const root = pm.getState(id).child?.pid ?? -1;
      expect(snapshot(root)).toEqual(expect.arrayContaining(workers));
      pm.forceKillAll();
      // Its root may be gone already: the recorded tree is killed too.
      expect(await gone(workers), 'a worker outlived the stop').toEqual([]);
      expect(await gone(pids)).toEqual([]);
    }, 30_000);
  },
);
