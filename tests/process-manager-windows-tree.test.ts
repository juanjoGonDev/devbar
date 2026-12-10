import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { makeCommandId } from '../src/compound-id.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { Group, GlobalSettings } from '../src/domain-types.js';
import { ProcessManager } from '../src/process-manager.js';
import { windowsTool } from '../src/path-helper.js';
import { descendantsOf, parsePidTable } from '../src/ports/socket-parsers.js';
import { isolatePackagedServiceConsole } from '../src/process/windows-job.js';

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
const GRACEFUL_CHILD_PREFIX = join(
  tmpdir(),
  `devbar-graceful-child-${String(process.pid)}`,
).replaceAll('\\', '/');
const GRACEFUL_CHILD_SCRIPT = `${GRACEFUL_CHILD_PREFIX}.cjs`;
const GRACEFUL_CHILD_READY = `${GRACEFUL_CHILD_PREFIX}.ready`;
const GRACEFUL_CHILD_SIGNAL = `${GRACEFUL_CHILD_PREFIX}.signal`;
const GRACEFUL_CHILD_CLOSED = `${GRACEFUL_CHILD_PREFIX}.closed`;
const GRACEFUL_CHILD_SOURCE = [
  "const fs = require('node:fs');",
  "const { spawn } = require('node:child_process');",
  "const child = spawn('ping', ['-n', '3600', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });",
  `process.on('SIGINT', () => { fs.writeFileSync('${GRACEFUL_CHILD_SIGNAL}', 'x'); setTimeout(() => { child.kill(); fs.writeFileSync('${GRACEFUL_CHILD_CLOSED}', 'x'); process.exit(0); }, 4000); });`,
  `fs.writeFileSync('${GRACEFUL_CHILD_READY}', 'x');`,
  'setInterval(() => {}, 1e6);',
].join('\n');
const SQLITE_PREFIX = join(
  tmpdir(),
  `devbar-sqlite-graceful-${String(process.pid)}`,
);
const SQLITE_SCRIPT = `${SQLITE_PREFIX}.cjs`;
const SQLITE_DB = `${SQLITE_PREFIX}.db`;
const SQLITE_READY = `${SQLITE_PREFIX}.ready`;
const SQLITE_CLOSED = `${SQLITE_PREFIX}.closed`;
const SQLITE_SOURCE = [
  "const fs = require('node:fs');",
  "const { DatabaseSync } = require('node:sqlite');",
  `const db = new DatabaseSync(${JSON.stringify(SQLITE_DB)});`,
  "db.exec('PRAGMA journal_mode=WAL');",
  "db.exec('CREATE TABLE rows (payload TEXT NOT NULL)');",
  "const insert = db.prepare('INSERT INTO rows (payload) VALUES (?)');",
  "const payload = 'x'.repeat(2048);",
  'let batches = 0;',
  'const timer = setInterval(() => {',
  "  db.exec('BEGIN');",
  '  try {',
  '    for (let i = 0; i < 200; i++) insert.run(payload);',
  "    db.exec('COMMIT');",
  '    batches++;',
  '  } catch (error) {',
  "    db.exec('ROLLBACK');",
  '    throw error;',
  '  }',
  '}, 20);',
  "process.on('SIGINT', () => {",
  '  clearInterval(timer);',
  '  db.close();',
  `  fs.writeFileSync(${JSON.stringify(SQLITE_CLOSED)}, String(batches));`,
  '  process.exit(0);',
  '});',
  `fs.writeFileSync(${JSON.stringify(SQLITE_READY)}, 'ready');`,
  'setInterval(() => {}, 1e6);',
].join('\n');
const VOLTA_NODE_SHIM = join(
  process.env.ProgramFiles || 'C:\\Program Files',
  'Volta',
  'node.exe',
);

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'Tree test',
  path: process.cwd(),
  env: [],
  commands: [
    { id: 'c1', name: 'Ping', command: COMMAND, env: [] },
    { id: 'c2', name: 'Graceful', command: GRACEFUL, env: [] },
    {
      id: 'c3',
      name: 'Graceful with child',
      command: `"${process.execPath}" "${GRACEFUL_CHILD_SCRIPT}"`,
      env: [],
    },
    {
      id: 'c4',
      name: 'SQLite cleanup',
      command: `node "${SQLITE_SCRIPT}"`,
      env: [
        {
          key: 'PATH',
          value: `${VOLTA_NODE_SHIM.slice(0, VOLTA_NODE_SHIM.lastIndexOf('\\'))};${process.env.PATH ?? ''}`,
        },
      ],
    },
  ],
  actions: [],
  preScripts: [],
});

const store = {
  getGroup: (id: string) => (id === GROUP.id ? GROUP : null),
  listGroups: () => [GROUP],
  getGlobalSettings: () => ({ interactiveTerminal: false }) as GlobalSettings,
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function withElectronGuiInInheritedConsole<T>(
  run: () => Promise<T>,
): Promise<T> {
  const stdout = Object.getOwnPropertyDescriptor(process, 'stdout')!;
  const isolated = process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE;
  const restoreConsole = isolatePackagedServiceConsole();
  if (restoreConsole === null)
    throw new Error('the test host console could not be detached');
  Object.defineProperty(process, 'stdout', {
    value: { isTTY: true },
    configurable: true,
  });
  try {
    return await run();
  } finally {
    Object.defineProperty(process, 'stdout', stdout);
    if (isolated === undefined)
      delete process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE;
    else process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE = isolated;
    restoreConsole();
  }
}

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

function consoleProcessIds(pid: number): number[] {
  const script = [
    "Add-Type -Namespace DevBar -Name Console -MemberDefinition '",
    '[DllImport("kernel32.dll")] public static extern bool FreeConsole();',
    '[DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);',
    '[DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList([Out] uint[] pids, uint count);',
    "';",
    '[DevBar.Console]::FreeConsole() | Out-Null;',
    `if (-not [DevBar.Console]::AttachConsole(${String(pid)})) { exit 1 };`,
    "$pids = New-Object 'System.UInt32[]' 256;",
    '$count = [DevBar.Console]::GetConsoleProcessList($pids, [uint32]$pids.Length);',
    'if ($count -eq 0 -or $count -gt $pids.Length) { exit 2 };',
    '$pids[0..($count - 1)] -join ","',
  ].join('\n');
  const stdout = execFileSync(
    windowsTool('powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 5_000 },
  );
  return stdout
    .trim()
    .split(',')
    .map((value) => Number(value));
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
      rmSync(GRACEFUL_CHILD_SCRIPT, { force: true });
      rmSync(GRACEFUL_CHILD_READY, { force: true });
      rmSync(GRACEFUL_CHILD_SIGNAL, { force: true });
      rmSync(GRACEFUL_CHILD_CLOSED, { force: true });
      rmSync(SQLITE_SCRIPT, { force: true });
      rmSync(SQLITE_READY, { force: true });
      rmSync(SQLITE_CLOSED, { force: true });
      rmSync(SQLITE_DB, { force: true });
      rmSync(`${SQLITE_DB}-wal`, { force: true });
      rmSync(`${SQLITE_DB}-shm`, { force: true });
    });

    it('stops a service with a real Ctrl+C it can handle, inside the grace', async () => {
      const warn = vi.spyOn(console, 'warn');
      await withElectronGuiInInheritedConsole(async () => {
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
        expect(
          existsSync(MARKER),
          `the SIGINT handler ran; Ctrl+C helper warnings: ${JSON.stringify(warn.mock.calls)}`,
        ).toBe(true);
        const missed = warn.mock.calls.filter((args) =>
          String(args[0]).includes('Ctrl+C did not reach'),
        );
        expect(missed).toEqual([]);
      });
    }, 30_000);

    it('isolates a GUI service from an inherited console and stops it gracefully', async () => {
      rmSync(MARKER, { force: true });
      let warnings = '';
      await withElectronGuiInInheritedConsole(async () => {
        const warn = vi.spyOn(console, 'warn');
        const pm = new ProcessManager(store);
        const id = makeCommandId('g1', 'c2');
        pm.start(id);
        const deadline = Date.now() + 10_000;
        let root: number | undefined;
        while (Date.now() < deadline) {
          root = pm.getState(id).child?.pid;
          if (root !== undefined && tree(root).node !== null) break;
          await sleep(250);
        }
        if (root === undefined)
          throw new Error(
            `the service never came up: ${JSON.stringify(pm.getState(id))}; logs=${JSON.stringify(pm.getLogs(id))}`,
          );
        const serviceTree = tree(root);
        if (serviceTree.node === null)
          throw new Error('the service Node process never came up');
        leftover = serviceTree.pids;
        expect(
          consoleProcessIds(root),
          'the service console includes its Node handler',
        ).toContain(serviceTree.node);
        await sleep(1_000);
        const stopped = await pm.stop(id);
        warnings = JSON.stringify(warn.mock.calls);
        if (stopped.ok) leftover = [];
        expect(stopped.ok, 'the isolated service tree stopped').toBe(true);
      });
      expect(
        existsSync(MARKER),
        `the service received Ctrl+C; helper warnings: ${warnings}`,
      ).toBe(true);
    }, 30_000);

    it('sends Ctrl+C to a Node service with a child before forcing its job', async () => {
      await withElectronGuiInInheritedConsole(async () => {
        for (const marker of [
          GRACEFUL_CHILD_READY,
          GRACEFUL_CHILD_SIGNAL,
          GRACEFUL_CHILD_CLOSED,
        ])
          rmSync(marker, { force: true });
        writeFileSync(GRACEFUL_CHILD_SCRIPT, GRACEFUL_CHILD_SOURCE, 'utf8');

        const pm = new ProcessManager(store);
        const id = makeCommandId('g1', 'c3');
        pm.start(id);
        const deadline = Date.now() + 10_000;
        let root: number | undefined;
        while (Date.now() < deadline) {
          root = pm.getState(id).child?.pid;
          if (
            root !== undefined &&
            existsSync(GRACEFUL_CHILD_READY) &&
            tree(root).node !== null
          )
            break;
          await sleep(250);
        }
        if (root === undefined || !existsSync(GRACEFUL_CHILD_READY))
          throw new Error('the graceful-with-child service never came up');
        leftover = tree(root).pids;

        await pm.stop(id);

        expect(
          existsSync(GRACEFUL_CHILD_SIGNAL),
          'the SIGINT handler ran',
        ).toBe(true);
        expect(
          existsSync(GRACEFUL_CHILD_CLOSED),
          'the child was closed cleanly',
        ).toBe(true);
        // The child writes this only after receiving Ctrl+C and closing itself.
        // That proves the graceful path won; wall-clock timing here is brittle
        // when Vitest is running the full suite under Windows process limits.
        expect(await gone(leftover)).toEqual([]);
      });
    }, 30_000);

    it('lets a synchronous SQLite service close its WAL after Ctrl+C', async () => {
      await withElectronGuiInInheritedConsole(async () => {
        for (const file of [
          SQLITE_SCRIPT,
          SQLITE_READY,
          SQLITE_CLOSED,
          SQLITE_DB,
          `${SQLITE_DB}-wal`,
          `${SQLITE_DB}-shm`,
        ])
          rmSync(file, { force: true });
        writeFileSync(SQLITE_SCRIPT, SQLITE_SOURCE, 'utf8');

        const pm = new ProcessManager(store);
        const id = makeCommandId('g1', 'c4');
        pm.start(id);
        const deadline = Date.now() + 10_000;
        let root: number | undefined;
        while (Date.now() < deadline) {
          root = pm.getState(id).child?.pid;
          if (root !== undefined && existsSync(SQLITE_READY)) break;
          await sleep(250);
        }
        if (root === undefined || !existsSync(SQLITE_READY))
          throw new Error('the SQLite service never came up');
        leftover = tree(root).pids;
        await sleep(500);

        await pm.stop(id);

        expect(
          existsSync(SQLITE_CLOSED),
          'the SIGINT handler closed SQLite',
        ).toBe(true);
        expect(Number(readFileSync(SQLITE_CLOSED, 'utf8'))).toBeGreaterThan(0);
        expect(
          existsSync(`${SQLITE_DB}-wal`),
          'the WAL was checkpointed and removed',
        ).toBe(false);
        expect(await gone(leftover)).toEqual([]);
      });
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
