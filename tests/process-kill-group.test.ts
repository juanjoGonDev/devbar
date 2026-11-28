import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { windowsTool } from '../src/path-helper.js';

/** The absolute System32 paths the stops run, never a PATH lookup. */
const TASKKILL = windowsTool('taskkill.exe');
const POWERSHELL = windowsTool('powershell.exe');

/**
 * `killGroup` — the only place DevBar signals a service, and the one place
 * the POSIX and Windows shapes are completely different: POSIX signals the
 * child's whole PROCESS GROUP (`kill(-pid)`), Windows has no such thing and
 * shells out to `taskkill /T /F`.
 *
 * Nothing real is signalled here: `process.kill` is spied on, and the
 * Windows branch runs against a mocked `node:child_process`. That is
 * deliberate — a real `process.kill(-pid)` from a unit test would signal
 * whatever process group happens to own that id on the contributor's box.
 */
/** What a mocked `spawnSync` returns: an exit status, or the spawn error. */
interface SyncResult {
  status: number | null;
  error?: Error;
}

const mocks = vi.hoisted(() => ({
  execFileCalls: [] as Array<{ file: string; args: readonly string[] }>,
  /** The callback the last `execFile` was given, so a test can fail it. */
  lastCallback: null as null | ((error: Error | null) => void),
  /** Makes `execFile` itself throw, the way a missing taskkill would. */
  throwOnExecFile: false,
  /** Throws for one call shape only (`taskkill-soft`: taskkill without /F;
   *  `powershell`: the Ctrl+C helper). */
  throwOnFile: null as string | null,
  /** `pid ppid created` lines the Windows process-table read answers. */
  pidTable: '',
  tableReads: 0,
  /** Holds every async table read until the test answers it. */
  holdTables: false,
  heldTables: [] as Array<() => void>,
  /** Makes every async table read fail. */
  tableError: null as Error | null,
  /** What the synchronous process-table read answers. */
  pidTableSync: '',
  /** What the next synchronous reads answer, in order (then `pidTableSync`). */
  pidTableSyncNext: [] as string[],
  /** Every process `execFile` launched, to see what was killed. */
  helpers: [] as Array<{
    file: string;
    timeout: number | undefined;
    killed: boolean;
    exitCode: number | null;
    kill: () => boolean;
  }>,
  /** What the next `spawnSync` calls return, in order (then success). */
  syncResults: [] as SyncResult[],
  syncCalls: [] as Array<{
    file: string;
    args: readonly string[];
    timeout: number | undefined;
  }>,
}));

vi.mock('node:child_process', () => ({
  execFileSync: (_file: string, args: readonly string[] = []) =>
    args.some((arg) => arg.includes('Win32_Process'))
      ? (mocks.pidTableSyncNext.shift() ?? mocks.pidTableSync)
      : '/devbar-test/shell-bin',
  spawnSync: (
    file: string,
    args: readonly string[],
    options: { timeout?: number },
  ) => {
    mocks.syncCalls.push({ file, args, timeout: options.timeout });
    return mocks.syncResults.shift() ?? { status: 0 };
  },
  execFile: (
    file: string,
    args: readonly string[],
    options: { timeout?: number },
    callback: (error: Error | null, stdout?: string) => void,
  ) => {
    // The process-table read a soft stop starts: answered apart, from
    // `pidTable`, so the kill calls below stay what each test asserts.
    if (args.some((arg) => arg.includes('Win32_Process'))) {
      mocks.tableReads += 1;
      const answer = (): void => callback(mocks.tableError, mocks.pidTable);
      if (mocks.holdTables) mocks.heldTables.push(answer);
      else queueMicrotask(answer);
      return {};
    }
    if (mocks.throwOnExecFile) throw new Error('spawn taskkill ENOENT');
    if (
      mocks.throwOnFile === 'taskkill-soft' &&
      file.endsWith('taskkill.exe') &&
      !args.includes('/F')
    )
      throw new Error('spawn taskkill EMFILE');
    if (mocks.throwOnFile === 'powershell' && file.endsWith('powershell.exe'))
      throw new Error('spawn powershell EMFILE');
    mocks.execFileCalls.push({ file, args });
    mocks.lastCallback = callback;
    const helper = {
      file,
      timeout: options.timeout,
      killed: false,
      exitCode: null as number | null,
      kill: () => {
        helper.killed = true;
        return true;
      },
    };
    mocks.helpers.push(helper);
    return helper;
  },
  spawn: () => {
    throw new Error('this suite never spawns');
  },
}));

type KillGroup = (
  child: ChildProcessWithoutNullStreams | null,
  signal: NodeJS.Signals,
) => Error | null;

/**
 * Re-import with a faked `process.platform`: `isWin` is read at module load
 * (src/platform.ts), so the branch under test is chosen at import time.
 */
async function killGroupFor(
  platform: 'win32' | 'linux' | 'darwin',
): Promise<KillGroup> {
  vi.resetModules();
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  const mod = await import('../src/process/spawn.js');
  return mod.killGroup;
}

function fakeChild(
  pid: number | undefined,
  kill: () => boolean = () => true,
): ChildProcessWithoutNullStreams {
  return { pid, kill } as unknown as ChildProcessWithoutNullStreams;
}

describe('src/process/spawn.ts — killGroup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mocks.execFileCalls.length = 0;
    mocks.lastCallback = null;
    mocks.throwOnExecFile = false;
    mocks.throwOnFile = null;
    mocks.syncCalls.length = 0;
    mocks.syncResults.length = 0;
    mocks.helpers.length = 0;
    mocks.pidTable = '';
    mocks.tableReads = 0;
    mocks.holdTables = false;
    mocks.heldTables.length = 0;
    mocks.tableError = null;
    mocks.pidTableSync = '';
    mocks.pidTableSyncNext = [];
  });

  describe('nothing to signal', () => {
    it('does nothing for a null child', async () => {
      const killGroup = await killGroupFor('linux');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      expect(killGroup(null, 'SIGTERM')).toBeNull();
      expect(kill).not.toHaveBeenCalled();
    });

    it('does nothing for a child that never got a pid', async () => {
      const killGroup = await killGroupFor('linux');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      expect(killGroup(fakeChild(undefined), 'SIGTERM')).toBeNull();
      expect(kill).not.toHaveBeenCalled();
    });
  });

  describe('POSIX', () => {
    it('signals the whole process group, not just the shell', async () => {
      // The NEGATIVE pid is the entire point: the tracked child is the login
      // shell, and the user's command (plus whatever it spawned) are its
      // children. Signalling `pid` alone would leave the real service alive.
      const killGroup = await killGroupFor('linux');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      expect(killGroup(fakeChild(4242), 'SIGTERM')).toBeNull();
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM');
    });

    it('forwards the signal it was given, not a fixed one', async () => {
      const killGroup = await killGroupFor('darwin');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      killGroup(fakeChild(77), 'SIGKILL');
      expect(kill).toHaveBeenCalledWith(-77, 'SIGKILL');
    });

    it('falls back to the child alone when the group no longer exists', async () => {
      // ESRCH here means the group is gone (or setpgid had not landed yet);
      // the child itself may still be reachable, so the fallback is the
      // difference between a stop that works and one that times out.
      const killGroup = await killGroupFor('linux');
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });
      const childKill = vi.fn(() => true);
      expect(killGroup(fakeChild(4242, childKill), 'SIGTERM')).toBeNull();
      expect(childKill).toHaveBeenCalledTimes(1);
    });

    it('reports the failure when neither the group nor the child can be signalled', async () => {
      const killGroup = await killGroupFor('linux');
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('EPERM on the group');
      });
      const error = killGroup(
        fakeChild(4242, () => {
          throw new Error('EPERM on the child');
        }),
        'SIGTERM',
      );
      // Reported, not swallowed: stop() turns this into a failed stop, which
      // keeps the entry RUNNING so a later start cannot duplicate it.
      expect(error?.message).toBe('EPERM on the child');
    });

    it('wraps a non-Error throw so the caller always gets an Error', async () => {
      const killGroup = await killGroupFor('linux');
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });
      const error = killGroup(
        fakeChild(4242, () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'not an Error at all';
        }),
        'SIGTERM',
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toBe('not an Error at all');
    });
  });

  describe('Windows', () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    /** Whether DevBar runs in a terminal its services share. */
    function sharedConsole(value: boolean): void {
      Object.defineProperty(process.stdout, 'isTTY', {
        configurable: true,
        value,
      });
    }

    afterEach(() => {
      if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    });

    it('forces the whole tree down with taskkill /T /F on SIGKILL', async () => {
      const killGroup = await killGroupFor('win32');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      expect(killGroup(fakeChild(4242), 'SIGKILL')).toBeNull();
      expect(mocks.execFileCalls).toEqual([
        { file: TASKKILL, args: ['/pid', '4242', '/T', '/F'] },
      ]);
      // A process-group signal would target a group id Windows does not have.
      expect(kill).not.toHaveBeenCalled();
    });

    it('asks a service with its own console to stop with Ctrl+C, then closes its windows', async () => {
      sharedConsole(false);
      const killGroup = await killGroupFor('win32');
      expect(killGroup(fakeChild(4242), 'SIGTERM')).toBeNull();
      const [ctrlC, close] = mocks.execFileCalls;
      expect(ctrlC?.file).toBe(POWERSHELL);
      const script = ctrlC?.args.at(-1) ?? '';
      expect(script).toContain('AttachConsole(4242)');
      expect(script).toContain('GenerateConsoleCtrlEvent(0, 0)');
      // No /F: a soft taskkill only closes windows, the forced one comes
      // after the grace period.
      expect(close).toEqual({
        file: TASKKILL,
        args: ['/pid', '4242', '/T'],
      });
      expect(mocks.execFileCalls).toHaveLength(2);
    });

    it('ends the Ctrl+C helper with the stop, well inside the grace period', async () => {
      sharedConsole(false);
      vi.resetModules();
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      const spawnModule = await import('../src/process/spawn.js');
      spawnModule.killGroup(fakeChild(4242), 'SIGTERM');
      const helper = mocks.helpers.find((h) => h.file === POWERSHELL);
      // Below stop()'s 5 s escalation: it never outlives the forced kill.
      expect(helper?.timeout).toBeLessThan(5_000);
      void spawnModule.releaseSoftKill(4242);
      expect(helper?.killed).toBe(true);
      // Released once: a second call is a no-op.
      await expect(spawnModule.releaseSoftKill(4242)).resolves.toBeUndefined();
    });

    it('ends the service stdin with the soft stop, answering a batch prompt', async () => {
      // An npm/pnpm .cmd service makes cmd.exe ask «Terminate batch job
      // (Y/N)?» after Ctrl+C: an ended stdin answers it with EOF.
      sharedConsole(false);
      const killGroup = await killGroupFor('win32');
      const end = vi.fn();
      const child = {
        pid: 4242,
        kill: () => true,
        stdin: { end },
      } as unknown as ChildProcessWithoutNullStreams;
      killGroup(child, 'SIGTERM');
      expect(end).toHaveBeenCalledTimes(1);
    });

    /** A Windows spawn module on fake timers, with `table` as the table. */
    async function windowsModule(table: string[]) {
      sharedConsole(true);
      vi.useFakeTimers();
      vi.resetModules();
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      mocks.pidTable = table.join('\n');
      return import('../src/process/spawn.js');
    }

    /** 4242's soft stop sent, its tree recorded first. */
    async function windowsStop(
      table: string[],
      spawnedAt: number | null = null,
    ) {
      const spawnModule = await windowsModule(table);
      const sent = spawnModule.softStop(
        fakeChild(4242),
        spawnedAt,
        () => false,
      );
      await vi.advanceTimersByTimeAsync(0); // the tree is read
      await expect(sent).resolves.toBeNull();
      mocks.execFileCalls.length = 0;
      return spawnModule;
    }

    const forced = (): string[][] =>
      mocks.execFileCalls
        .filter((c) => c.file === TASKKILL && c.args[0] === '/F')
        .map((c) => [...c.args]);

    describe('the soft stop and the reap of what outlived the root', () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it('reads the tree before Ctrl+C, waiting a second and a half at most', async () => {
        sharedConsole(false);
        const spawnModule = await windowsModule(['4242 1 1000']);
        sharedConsole(false);
        mocks.holdTables = true;
        let sent = false;
        void spawnModule
          .softStop(fakeChild(4242), null, () => false)
          .then(() => {
            sent = true;
          });
        await vi.advanceTimersByTimeAsync(1_499);
        expect(sent).toBe(false);
        expect(mocks.helpers.some((h) => h.file === POWERSHELL)).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(sent).toBe(true); // the read never came: Ctrl+C anyway
        expect(mocks.helpers.some((h) => h.file === POWERSHELL)).toBe(true);
      });

      it('takes a fresh read, never one already under way, shared by a stopAll', async () => {
        const spawnModule = await windowsModule(['4242 1 1000', '5353 1 1100']);
        mocks.holdTables = true;
        void spawnModule.softStop(fakeChild(4242), null, () => false);
        void spawnModule.softStop(fakeChild(5353), null, () => false);
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.tableReads).toBe(1); // one read for both
        // A stop asked while that read runs reads again.
        void spawnModule.softStop(fakeChild(6464), null, () => false);
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.tableReads).toBe(2);
      });

      it('finds the tree of a root already gone from its spawn time', async () => {
        // 4242 exited before the read; 500 still names it as parent.
        const spawnModule = await windowsStop(['500 4242 2000'], 1_500);
        const reaping = spawnModule.reapTree(4242);
        await vi.advanceTimersByTimeAsync(5_100);
        expect(forced()).toEqual([['/F', '/PID', '500']]);
        mocks.lastCallback?.(null);
        await reaping;
      });

      it('gives them the rest of the grace, then forces them down', async () => {
        // 4242 (cmd.exe) runs 500 (node), which started 501 (`start /b`).
        const spawnModule = await windowsStop([
          '4242 1 1000',
          '500 4242 2000',
          '501 500 3000',
          '900 1 4000',
        ]);
        await vi.advanceTimersByTimeAsync(1_000);
        // The root exited a second in; 501 ignored the Ctrl+C.
        mocks.pidTable = ['501 500 3000', '900 1 4000'].join('\n');
        const reaping = spawnModule.reapTree(4242);
        await vi.advanceTimersByTimeAsync(3_900);
        expect(forced()).toEqual([]); // still finishing what it writes
        await vi.advanceTimersByTimeAsync(200);
        expect(forced()).toEqual([['/F', '/PID', '501']]);
        // A quit waits for the kill itself, not just its launch.
        let settled = false;
        const quitting = spawnModule.reapsSettled(5_000).then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);
        mocks.lastCallback?.(null);
        await reaping;
        await quitting;
        expect(settled).toBe(true);
        // Reaped once: nothing left to do a second time.
        mocks.execFileCalls.length = 0;
        await spawnModule.reapTree(4242);
        expect(mocks.execFileCalls).toEqual([]);
      });

      it('kills from the last read once the grace is over, reading nothing new', async () => {
        const spawnModule = await windowsStop(['4242 1 1000', '500 4242 2000']);
        await vi.advanceTimersByTimeAsync(6_000); // stop() gave up
        const reads = mocks.tableReads;
        const reaping = spawnModule.reapTree(4242);
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.tableReads).toBe(reads);
        expect(forced()).toEqual([['/F', '/PID', '500']]);
        mocks.lastCallback?.(null);
        await reaping;
      });

      it('keeps the last survivors when a read fails, and says so', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const spawnModule = await windowsStop(['4242 1 1000', '500 4242 2000']);
        mocks.tableError = new Error('powershell timed out');
        const reaping = spawnModule.reapTree(4242);
        await vi.advanceTimersByTimeAsync(5_100);
        expect(forced()).toEqual([['/F', '/PID', '500']]);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('powershell timed out'),
        );
        mocks.lastCallback?.(null);
        await reaping;
      });

      it('ends early, killing nothing, once they exit on their own', async () => {
        const spawnModule = await windowsStop(['4242 1 1000', '500 4242 2000']);
        let done = false;
        void spawnModule.reapTree(4242).then(() => {
          done = true;
        });
        await vi.advanceTimersByTimeAsync(1_000);
        mocks.pidTable = '900 1 4000'; // 500 finished its shutdown
        await vi.advanceTimersByTimeAsync(600);
        expect(done).toBe(true);
        expect(forced()).toEqual([]);
      });

      it('never reaps a process created before the root, nor a reused pid', async () => {
        // 777 (explorer.exe) names 4242 as parent: its own parent died long
        // ago and the pid now belongs to the service.
        const spawnModule = await windowsStop([
          '4242 1 1000',
          '500 4242 2000',
          '777 4242 500',
          '778 777 600',
        ]);
        // 500 exited and its pid went to an unrelated process.
        mocks.pidTable = ['500 1 9000', '777 4242 500', '778 777 600'].join(
          '\n',
        );
        const reaping = spawnModule.reapTree(4242);
        await vi.advanceTimersByTimeAsync(6_000);
        await reaping;
        expect(forced()).toEqual([]);
      });

      it('lets the session-end kill take the trees stops already recorded', async () => {
        const spawnModule = await windowsStop(['4242 1 1000', '500 4242 2000']);
        // The root is gone by the session end; 500 still runs.
        mocks.pidTableSync = '500 4242 2000';
        spawnModule.forceKillTrees([fakeChild(4242)], 3_000);
        expect(mocks.syncCalls.map((c) => c.args)).toContainEqual([
          '/F',
          '/PID',
          '500',
        ]);
      });

      it('lets a quit go on when a reap outlasts its budget', async () => {
        const spawnModule = await windowsStop(['4242 1 1000', '500 4242 2000']);
        void spawnModule.reapTree(4242);
        const quitting = spawnModule.reapsSettled(10);
        await vi.advanceTimersByTimeAsync(10);
        await expect(quitting).resolves.toBeUndefined();
      });
    });

    it('logs a Ctrl+C helper that cannot launch, and still closes the windows', async () => {
      sharedConsole(false);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const killGroup = await killGroupFor('win32');
      mocks.throwOnFile = 'powershell';
      expect(killGroup(fakeChild(4242), 'SIGTERM')).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('spawn powershell EMFILE'),
      );
      expect(mocks.execFileCalls).toContainEqual({
        file: TASKKILL,
        args: ['/pid', '4242', '/T'],
      });
    });

    it('never sends Ctrl+C to a console the service shares with DevBar', async () => {
      // Started from a terminal, the service shares it: Ctrl+C there would
      // also hit DevBar itself and the terminal's own process.
      sharedConsole(true);
      const killGroup = await killGroupFor('win32');
      expect(killGroup(fakeChild(4242), 'SIGTERM')).toBeNull();
      expect(mocks.execFileCalls).toEqual([
        { file: TASKKILL, args: ['/pid', '4242', '/T'] },
      ]);
    });

    it('stays quiet when a soft stop is refused, the forced one follows', async () => {
      sharedConsole(true);
      const killGroup = await killGroupFor('win32');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      killGroup(fakeChild(4242), 'SIGTERM');
      mocks.lastCallback?.(
        new Error('This process can only be terminated forcefully'),
      );
      expect(logged).not.toHaveBeenCalled();
    });

    it('forces the tree down at once when the soft stop cannot be launched', async () => {
      sharedConsole(true);
      mocks.throwOnFile = 'taskkill-soft';
      const killGroup = await killGroupFor('win32');
      expect(killGroup(fakeChild(4242), 'SIGTERM')).toBeNull();
      expect(mocks.execFileCalls).toEqual([
        { file: TASKKILL, args: ['/pid', '4242', '/T', '/F'] },
      ]);
    });

    it('logs an async forced taskkill failure instead of losing it', async () => {
      // A swallowed taskkill error is the only way stop() can reach its
      // 6.5 s give-up; without this line the give-up is unexplainable.
      const killGroup = await killGroupFor('win32');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      killGroup(fakeChild(4242), 'SIGKILL');
      expect(mocks.lastCallback).not.toBeNull();
      mocks.lastCallback?.(new Error('Access is denied.'));
      expect(logged).toHaveBeenCalledWith(
        'taskkill failed for pid 4242: Access is denied.',
      );
    });

    it('stays quiet when taskkill reports no error', async () => {
      const killGroup = await killGroupFor('win32');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      killGroup(fakeChild(4242), 'SIGKILL');
      mocks.lastCallback?.(null);
      expect(logged).not.toHaveBeenCalled();
    });

    it('reports a taskkill that could not even be launched', async () => {
      mocks.throwOnExecFile = true;
      const killGroup = await killGroupFor('win32');
      const error = killGroup(fakeChild(4242), 'SIGKILL');
      expect(error?.message).toBe('spawn taskkill ENOENT');
    });
  });

  describe('forceKillTrees — the last resort before the process ends', () => {
    async function forceKillTreesFor(platform: 'win32' | 'linux') {
      vi.resetModules();
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      return (await import('../src/process/spawn.js')).forceKillTrees;
    }

    it('waits for each taskkill /T /F on Windows, within one shared budget', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      let clock = 1_000;
      forceKillTrees([fakeChild(11), fakeChild(22)], 3_000, () => {
        const t = clock;
        clock += 1_000; // a second passes between readings
        return t;
      });
      expect(mocks.syncCalls).toEqual([
        {
          file: TASKKILL,
          args: ['/pid', '11', '/T', '/F'],
          timeout: 2_000,
        },
        {
          file: TASKKILL,
          args: ['/pid', '22', '/T', '/F'],
          timeout: 1_000,
        },
      ]);
    });

    it('logs a forced kill that failed, timed out or exited nonzero', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.syncResults.push(
        { status: 1 },
        {
          status: null,
          error: Object.assign(new Error('spawnSync taskkill ETIMEDOUT'), {
            code: 'ETIMEDOUT',
          }),
        },
      );
      forceKillTrees([fakeChild(11), fakeChild(22)], 3_000);
      expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
        'forced taskkill failed for pid 11: exit code 1',
        'forced taskkill failed for pid 22: spawnSync taskkill ETIMEDOUT',
      ]);
    });

    it('takes «process not found» as a tree already gone', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.syncResults.push({ status: 128 });
      forceKillTrees([fakeChild(11)], 3_000);
      expect(logged).not.toHaveBeenCalled();
    });

    it('still dispatches the kill of a tree the budget left no time for', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      const times = [0, 5_000]; // the budget is spent before the first kill
      forceKillTrees([fakeChild(33)], 3_000, () => times.shift() ?? 5_000);
      // Out of budget before it started: launched, not awaited.
      expect(mocks.syncCalls).toEqual([]);
      expect(mocks.execFileCalls).toEqual([
        { file: TASKKILL, args: ['/pid', '33', '/T', '/F'] },
      ]);
    });

    it('also forces the descendants a gone root left behind', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      mocks.pidTableSync = [
        '11 1 100',
        '12 11 200',
        '13 12 300',
        '99 1 50',
      ].join('\n');
      forceKillTrees([fakeChild(11)], 3_000);
      expect(mocks.syncCalls.map((c) => c.args)).toEqual([
        ['/pid', '11', '/T', '/F'],
        ['/F', '/PID', '12', '/PID', '13'],
      ]);
    });

    it('spares a descendant whose pid another process took meanwhile', async () => {
      const forceKillTrees = await forceKillTreesFor('win32');
      mocks.pidTableSyncNext = [
        ['11 1 100', '12 11 200', '13 12 300'].join('\n'),
        ['12 1 900', '13 12 300'].join('\n'),
      ];
      forceKillTrees([fakeChild(11)], 3_000);
      expect(mocks.syncCalls.map((c) => c.args)).toEqual([
        ['/pid', '11', '/T', '/F'],
        ['/F', '/PID', '13'],
      ]);
    });

    it('sends SIGKILL to each process group on POSIX, already synchronous', async () => {
      const forceKillTrees = await forceKillTreesFor('linux');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      forceKillTrees([fakeChild(44)], 3_000);
      expect(kill).toHaveBeenCalledWith(-44, 'SIGKILL');
      expect(mocks.syncCalls).toEqual([]);
    });
  });
});
