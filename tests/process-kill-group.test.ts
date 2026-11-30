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
  /** Every process `execFile` launched, to see what was killed. */
  helpers: [] as Array<{
    file: string;
    timeout: number | undefined;
    killed: boolean;
    exitCode: number | null;
    kill: () => boolean;
    /** What the helper prints, as it prints it. */
    stdout: { on: (event: string, listener: (chunk: string) => void) => void };
    print: (chunk: string) => void;
  }>,
  /** Each Ctrl+C helper's callback, to settle it. */
  helperCallbacks: [] as Array<(error: Error | null, stdout?: string) => void>,
  /** Holds on a service's pid, in order, with their releases. */
  holds: [] as string[],
  /** What the next `spawnSync` calls return, in order (then success). */
  syncResults: [] as SyncResult[],
  syncCalls: [] as Array<{
    file: string;
    args: readonly string[];
    timeout: number | undefined;
  }>,
}));

vi.mock('../src/process/windows-job.js', () => ({
  // The pid a Ctrl+C helper targets, held for as long as the helper runs.
  holdProcess: (pid: number) => {
    mocks.holds.push(`hold:${String(pid)}`);
    return () => mocks.holds.push(`release:${String(pid)}`);
  },
}));

vi.mock('node:child_process', () => ({
  execFileSync: () => '/devbar-test/shell-bin',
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
    if (file.endsWith('powershell.exe')) mocks.helperCallbacks.push(callback);
    const listeners: Array<(chunk: string) => void> = [];
    const helper = {
      file,
      timeout: options.timeout,
      killed: false,
      exitCode: null as number | null,
      kill: () => {
        helper.killed = true;
        return true;
      },
      stdout: {
        on: (_event: string, listener: (chunk: string) => void) => {
          listeners.push(listener);
        },
      },
      print: (chunk: string) => {
        for (const listener of listeners) listener(chunk);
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
  onSent?: (sent: boolean) => void,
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
      spawnModule.releaseSoftKill(4242);
      expect(helper?.killed).toBe(true);
      // Released once: a second call is a no-op.
      expect(() => spawnModule.releaseSoftKill(4242)).not.toThrow();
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
      // Not before the Ctrl+C attempt settles: an EOF first could end the
      // service before it got the event.
      expect(end).not.toHaveBeenCalled();
      mocks.helpers.find((h) => h.file === POWERSHELL)?.print('sent\r\n');
      expect(end).toHaveBeenCalledTimes(1);
    });

    it('ends the stdin of a service sharing the console at once', async () => {
      sharedConsole(true);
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

    it('holds the service pid from before the Ctrl+C helper until it settles', async () => {
      sharedConsole(false);
      mocks.holds.length = 0;
      const killGroup = await killGroupFor('win32');
      killGroup(fakeChild(4242), 'SIGTERM');
      const helper = mocks.helpers.find((h) => h.file === POWERSHELL);
      expect(helper).toBeDefined();
      expect(mocks.holds).toEqual(['hold:4242']);
      mocks.helperCallbacks.at(0)?.(null); // the helper exited

      expect(mocks.holds).toEqual(['hold:4242', 'release:4242']);
    });

    it('says Ctrl+C was sent only when its helper printed so', async () => {
      sharedConsole(false);
      mocks.helperCallbacks.length = 0;
      const killGroup = await killGroupFor('win32');
      const answers: boolean[] = [];
      killGroup(fakeChild(4242), 'SIGTERM', (sent) => answers.push(sent));
      const script =
        mocks.helpers.find((h) => h.file === POWERSHELL) &&
        mocks.execFileCalls.find((c) => c.file === POWERSHELL)?.args.at(-1);
      expect(script).toContain("Write-Output 'sent'");
      mocks.helpers.find((h) => h.file === POWERSHELL)?.print('sent\r\n');
      mocks.helperCallbacks.at(0)?.(null);
      killGroup(fakeChild(5353), 'SIGTERM', (sent) => answers.push(sent));
      mocks.helperCallbacks.at(1)?.(new Error('exit code 1'));
      expect(answers).toEqual([true, false]);
    });

    it('counts Ctrl+C as sent as soon as the line arrives, even if the helper then times out', async () => {
      sharedConsole(false);
      mocks.helperCallbacks.length = 0;
      const killGroup = await killGroupFor('win32');
      const answers: boolean[] = [];
      killGroup(fakeChild(4242), 'SIGTERM', (sent) => answers.push(sent));
      const helper = mocks.helpers.find((h) => h.file === POWERSHELL);
      helper?.print('se');
      expect(answers).toEqual([]);
      helper?.print('sent\r\n');
      expect(answers).toEqual([true]);
      // PowerShell hung after printing: its timeout kill reports once more.
      mocks.helperCallbacks.at(0)?.(new Error('killed by timeout'));
      expect(answers).toEqual([true]);
    });

    it('sends nothing but the soft taskkill to a shared console, at once', async () => {
      sharedConsole(true);
      const killGroup = await killGroupFor('win32');
      const answers: boolean[] = [];
      killGroup(fakeChild(4242), 'SIGTERM', (sent) => answers.push(sent));
      expect(answers).toEqual([true]);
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

  describe('stopLabel — how a stopped service exit reads', () => {
    async function spawnFor(platform: 'win32' | 'linux') {
      vi.resetModules();
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      return import('../src/process/spawn.js');
    }

    it('names the signal on POSIX', async () => {
      const { stopLabel } = await spawnFor('linux');
      expect(stopLabel(fakeChild(1), 'SIGTERM')).toBe('■ stopped (SIGTERM)');
    });

    it('names taskkill only when a forced one ran on that service', async () => {
      const spawn = await spawnFor('win32');
      const graceful = fakeChild(4242);
      spawn.killGroup(graceful, 'SIGTERM');
      expect(spawn.stopLabel(graceful, null)).toBe('■ stopped');
      const forced = fakeChild(5353);
      spawn.killGroup(forced, 'SIGKILL');
      expect(spawn.stopLabel(forced, null)).toBe('■ stopped (taskkill)');
      const atSessionEnd = fakeChild(6464);
      spawn.forceKillTrees([atSessionEnd]);
      expect(spawn.stopLabel(atSessionEnd, null)).toBe('■ stopped (taskkill)');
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

    it('sends SIGKILL to each process group on POSIX, already synchronous', async () => {
      const forceKillTrees = await forceKillTreesFor('linux');
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      forceKillTrees([fakeChild(44)], 3_000);
      expect(kill).toHaveBeenCalledWith(-44, 'SIGKILL');
      expect(mocks.syncCalls).toEqual([]);
    });
  });
});
