import { describe, expect, it, vi } from 'vitest';
import {
  createShutdownController,
  routeExits,
  withDeadline,
  type ShutdownDeps,
} from '../src/main/shutdown.js';
import type { ResumeExitReason, ResumeExtras } from '../src/session-resume.js';

interface Flush {
  exit: ResumeExitReason;
  ids: readonly string[] | undefined;
  extras?: ResumeExtras | undefined;
}

function harness(overrides: Partial<ShutdownDeps> = {}) {
  const flushes: Flush[] = [];
  const calls: string[] = [];
  let stopAllResult = { ok: true, failed: [] as string[] };
  let stopAllDelay: Promise<void> | null = null;
  const deps: ShutdownDeps = {
    isPrimary: true,
    smokeMode: false,
    repoWatcher: { closeAll: () => calls.push('closeAll') },
    remoteServer: { close: () => calls.push('remoteClose') },
    workflowRunner: {
      shutdown: () => calls.push('wfShutdown'),
      anyRunning: () => false,
      cancelAll: () => calls.push('cancel'),
    },
    processManager: {
      shutdown: () => calls.push('pmShutdown'),
      endsWithDevBar: () => false,
      runningIds: () => [],
      stopAll: async () => {
        if (stopAllDelay) await stopAllDelay;
        return stopAllResult;
      },
      forceKillAll: () => calls.push('forceKillAll'),
    },
    sessionResume: () => ({
      flush: (exit, ids, extras) => {
        flushes.push({ exit, ids, ...(extras ? { extras } : {}) });
        return true;
      },
      snapshot: (exit, ids, extras) => {
        calls.push('snapshot');
        flushes.push({ exit, ids, ...(extras ? { extras } : {}) });
        return true;
      },
    }),
    runningSet: () => ({
      services: ['cmd:g1:web', 'cmd:g1:api'],
      actions: [],
      workflows: [],
    }),
    releaseConfigCloseGuard: () => calls.push('releaseGuard'),
    stopUpdates: () => calls.push('stopUpdates'),
    abortReport: () => calls.push('abortReport'),
    stopSchedules: () => calls.push('stopSchedules'),
    appQuit: () => calls.push('quit'),
    processExit: (code) => calls.push(`exit:${code}`),
    setTimer: (fn) => {
      calls.push('timer');
      return fn;
    },
    ...overrides,
  };
  return {
    controller: createShutdownController(deps),
    flushes,
    calls,
    setStopAll: (value: { ok: boolean; failed: string[] }) => {
      stopAllResult = value;
    },
    blockStopAll: (promise: Promise<void>) => {
      stopAllDelay = promise;
    },
  };
}

describe('src/main/shutdown.ts', () => {
  describe('withDeadline', () => {
    it('passes a value through', async () => {
      await expect(withDeadline(Promise.resolve(7), 50)).resolves.toBe(7);
    });

    it('propagates a rejection as an Error', async () => {
      await expect(
        withDeadline(Promise.reject(new Error('nope')), 50),
      ).rejects.toThrow('nope');
    });

    it('rejects when the promise outlives the deadline', async () => {
      await expect(
        withDeadline(new Promise(() => undefined), 5),
      ).rejects.toThrow(/still not done after 5 ms/);
    });
  });

  describe('cleanup', () => {
    it('drops the config close veto and stops the watchers before stopping services', async () => {
      const h = harness();
      await h.controller.cleanup();
      expect(h.calls.slice(0, 7)).toEqual([
        'pmShutdown',
        'wfShutdown',
        'stopSchedules',
        'releaseGuard',
        'stopUpdates',
        'abortReport',
        'closeAll',
      ]);
      expect(h.controller.phase()).toBe('done');
    });

    it('stops the remote-control server with the watchers, before the services', async () => {
      const h = harness();
      await h.controller.cleanup();
      expect(h.calls.slice(3, 8)).toEqual([
        'releaseGuard',
        'stopUpdates',
        'abortReport',
        'closeAll',
        'remoteClose',
      ]);
    });

    it('cancels the running workflows', async () => {
      const h = harness({
        workflowRunner: {
          shutdown: () => undefined,
          anyRunning: () => true,
          cancelAll: () => 'cancelled',
        },
      });
      await h.controller.cleanup();
      expect(h.controller.phase()).toBe('done');
    });

    it('survives a workflow cancel that throws', async () => {
      const h = harness({
        workflowRunner: {
          shutdown: () => undefined,
          anyRunning: () => true,
          cancelAll: () => {
            throw new Error('nope');
          },
        },
      });
      await expect(h.controller.cleanup()).resolves.toBeUndefined();
    });

    it('flushes the running set as a deliberate quit by default', async () => {
      const h = harness();
      await h.controller.cleanup();
      expect(h.flushes).toEqual([
        {
          exit: 'quit',
          ids: ['cmd:g1:web', 'cmd:g1:api'],
          extras: { actions: [], workflows: [] },
        },
      ]);
    });

    it('captures the running actions and workflows before cancelling them', async () => {
      let cancelled = false;
      const h = harness({
        workflowRunner: {
          shutdown: () => undefined,
          anyRunning: () => !cancelled,
          cancelAll: () => {
            cancelled = true;
          },
        },
        runningSet: () => ({
          services: ['cmd:g1:web'],
          actions: cancelled ? [] : ['act:g1:build'],
          workflows: cancelled ? [] : ['wf1'],
        }),
      });
      h.controller.markUpdateExit(true);
      await h.controller.cleanup();
      expect(h.flushes[0]).toEqual({
        exit: 'update',
        ids: ['cmd:g1:web'],
        extras: { actions: ['act:g1:build'], workflows: ['wf1'] },
      });
    });

    it('hands over only the services when the exit is not an update', async () => {
      const h = harness({
        runningSet: () => ({
          services: ['cmd:g1:web'],
          actions: ['act:g1:build'],
          workflows: ['wf1'],
        }),
      });
      h.controller.onTerminalSignal(); // a kill: services resume, as before
      await h.controller.cleanup();
      expect(h.flushes[0]).toEqual({
        exit: 'kill',
        ids: ['cmd:g1:web'],
        extras: { actions: [], workflows: [] },
      });
    });

    it('resumes nothing after an update the user chose not to resume', async () => {
      const h = harness();
      h.controller.markUpdateExit(false);
      await h.controller.cleanup();
      expect(h.flushes).toEqual([
        { exit: 'update', ids: [], extras: { actions: [], workflows: [] } },
      ]);
    });

    it('records an update exit once the updater marks one', async () => {
      const h = harness();
      h.controller.markUpdateExit(true);
      await h.controller.cleanup();
      expect(h.flushes[0]?.exit).toBe('update');
    });

    it('writes no snapshot in smoke mode', async () => {
      const h = harness({ smokeMode: true });
      await h.controller.cleanup();
      expect(h.flushes).toEqual([]);
    });

    it('writes no snapshot before the tracker exists', async () => {
      const h = harness({ sessionResume: () => null });
      await h.controller.cleanup();
      expect(h.flushes).toEqual([]);
    });

    it('rewrites the snapshot without the services that survived the stop', async () => {
      const h = harness();
      h.setStopAll({ ok: false, failed: ['cmd:g1:api'] });
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      await h.controller.cleanup();
      expect(h.flushes).toHaveLength(2);
      expect(h.flushes[1]?.ids).toEqual(['cmd:g1:web']);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('still finishes when stopAll blows up', async () => {
      const h = harness({
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          forceKillAll: () => undefined,
          stopAll: () => Promise.reject(new Error('wedged')),
        },
      });
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      await h.controller.cleanup();
      expect(h.controller.phase()).toBe('done');
      expect(error).toHaveBeenCalledWith('shutdown cleanup: wedged');
      // Whatever still runs is kept out of the next launch's resume.
      expect(h.flushes).toHaveLength(2);
      error.mockRestore();
    });

    it('is a no-op once it has finished', async () => {
      const h = harness();
      await h.controller.cleanup();
      await h.controller.cleanup();
      expect(h.flushes).toHaveLength(1);
    });

    it('shares the in-flight cleanup with a second caller', async () => {
      let release = (): void => undefined;
      const h = harness();
      h.blockStopAll(
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      const first = h.controller.cleanup();
      const second = h.controller.cleanup();
      expect(h.controller.phase()).toBe('cleaning');
      release();
      await Promise.all([first, second]);
      expect(h.flushes).toHaveLength(1);
    });
  });

  describe('updates', () => {
    it('stops the update checks and downloads before stopping services', async () => {
      const order: string[] = [];
      const h = harness({
        stopUpdates: () => order.push('stopUpdates'),
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          forceKillAll: () => undefined,
          stopAll: () => {
            order.push('stopAll');
            return Promise.resolve({ ok: true, failed: [] });
          },
        },
      });
      await h.controller.cleanup();
      expect(order).toEqual(['stopUpdates', 'stopAll']);
    });

    it('still stops the services when stopping the updates throws', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const stopped: string[] = [];
      const h = harness({
        stopUpdates: () => {
          throw new Error('timer gone');
        },
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          forceKillAll: () => undefined,
          stopAll: () => {
            stopped.push('stopAll');
            return Promise.resolve({ ok: true, failed: [] });
          },
        },
      });
      await h.controller.cleanup();
      expect(stopped).toEqual(['stopAll']);
      expect(h.calls).toContain('abortReport');
      error.mockRestore();
    });
  });

  describe('the exit reason', () => {
    it('keeps the reason a cleanup began with, whatever arrives meanwhile', async () => {
      const h = harness();
      h.setStopAll({ ok: false, failed: ['cmd:g1:api'] });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      let release: () => void = () => undefined;
      h.blockStopAll(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const cleaning = h.controller.cleanup(); // a deliberate quit
      h.controller.onTerminalSignal(); // Ctrl+C in the terminal meanwhile
      h.controller.onSessionEnd(); // and a logoff
      release();
      await cleaning;
      // Both writes, the survivors' rewrite included, say «quit».
      expect(h.flushes.map((f) => f.exit)).toEqual(['quit', 'quit']);
      error.mockRestore();
    });

    it('never replaces an update with a kill', async () => {
      const h = harness();
      h.controller.markUpdateExit(true);
      h.controller.onTerminalSignal();
      await h.controller.cleanup();
      expect(h.flushes[0]?.exit).toBe('update');
    });
  });

  describe('the stop deadline', () => {
    it('logs every survivor, resumable or not, when it goes by', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const h = harness({
        stopAllDeadlineMs: 10,
        processManager: {
          // A confirm-gated service and a pre-script are not resumable, but
          // they still run.
          runningIds: () => ['cmd:g1:gated', 'pre:g1:migrate'],
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          forceKillAll: () => undefined,
          stopAll: () => new Promise(() => undefined),
        },
      });
      await h.controller.cleanup();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('cmd:g1:gated, pre:g1:migrate'),
      );
      error.mockRestore();
    });

    it('drops what still runs from the resume snapshot when it goes by', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      let stopping = false;
      const h = harness({
        stopAllDeadlineMs: 10,
        runningSet: () => ({
          // Before the stops both run; at the deadline only api still does.
          services: stopping ? ['cmd:g1:api'] : ['cmd:g1:web', 'cmd:g1:api'],
          actions: [],
          workflows: [],
        }),
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => (stopping ? ['cmd:g1:api'] : []),
          forceKillAll: () => undefined,
          stopAll: () => {
            stopping = true;
            return new Promise(() => undefined); // wedged
          },
        },
      });
      await h.controller.cleanup();
      expect(h.flushes.map((f) => f.ids)).toEqual([
        ['cmd:g1:web', 'cmd:g1:api'],
        ['cmd:g1:web'],
      ]);
      error.mockRestore();
    });
  });

  describe('onSessionEnd', () => {
    it('stops the services through the same cleanup, then quits', async () => {
      const h = harness();
      h.controller.onSessionEnd();
      await h.controller.cleanup();
      await Promise.resolve();
      expect(h.calls).toContain('stopUpdates');
      expect(h.calls.filter((call) => call === 'quit')).toHaveLength(1);
      // An OS shutdown or reboot is not a deliberate «stop everything»: the
      // services come back at the next launch, on every OS.
      expect(h.flushes[0]?.exit).toBe('kill');
    });

    it('runs the cleanup once when several windows report the session end', async () => {
      let stops = 0;
      const h = harness({
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          forceKillAll: () => undefined,
          stopAll: () => {
            stops += 1;
            return Promise.resolve({ ok: true, failed: [] });
          },
        },
      });
      h.controller.onSessionEnd();
      h.controller.onSessionEnd();
      h.controller.onBeforeQuit({ preventDefault: vi.fn() });
      await h.controller.cleanup();
      await Promise.resolve();
      expect(stops).toBe(1);
      expect(h.calls.filter((call) => call === 'quit')).toHaveLength(1);
    });

    it('saves the resume snapshot and forces the services down synchronously when the session ends for good', () => {
      // Windows terminates the process right after 'session-end': nothing
      // after the first await is guaranteed to run.
      const h = harness();
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd(true);
      expect(h.flushes[0]?.exit).toBe('kill');
      expect(h.calls).toContain('forceKillAll');
    });

    it('writes the resume snapshot, forces the services down, then cleans up', () => {
      const order: string[] = [];
      const h = harness({
        sessionResume: () => ({
          flush: () => {
            order.push('flush');
            return true;
          },
          snapshot: () => true,
        }),
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          stopAll: () => {
            order.push('stopAll');
            return new Promise(() => undefined);
          },
          forceKillAll: () => order.push('forceKillAll'),
        },
      });
      h.controller.onSessionEnd(true);
      // No soft stop (and its Ctrl+C helper) before the forced kills.
      expect(order.slice(0, 3)).toEqual(['flush', 'forceKillAll', 'flush']);
      expect(order.indexOf('stopAll')).toBeGreaterThan(
        order.indexOf('forceKillAll'),
      );
    });

    it('stops gracefully, forcing nothing, on the advance notice', () => {
      const h = harness();
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd();
      expect(h.flushes).toHaveLength(1);
      expect(h.calls).not.toContain('forceKillAll');
    });

    it('quits a second instance straight away', () => {
      const h = harness({ isPrimary: false });
      h.controller.onSessionEnd();
      expect(h.calls).toEqual(['quit']);
    });
  });

  describe('onBeforeQuit', () => {
    it('holds the quit and re-issues it after the cleanup', async () => {
      const h = harness();
      const event = { preventDefault: vi.fn() };
      h.controller.onBeforeQuit(event);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      await h.controller.cleanup();
      await Promise.resolve();
      expect(h.calls).toContain('quit');
    });

    it('queues exactly one follow-up quit', async () => {
      const h = harness();
      h.controller.onBeforeQuit({ preventDefault: vi.fn() });
      h.controller.onBeforeQuit({ preventDefault: vi.fn() });
      await h.controller.cleanup();
      await Promise.resolve();
      expect(h.calls.filter((c) => c === 'quit')).toHaveLength(1);
    });

    it('lets a finished shutdown die', async () => {
      const h = harness();
      await h.controller.cleanup();
      const event = { preventDefault: vi.fn() };
      h.controller.onBeforeQuit(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
    });

    it('never holds a second instance, which owns no snapshot', () => {
      const h = harness({ isPrimary: false });
      const event = { preventDefault: vi.fn() };
      h.controller.onBeforeQuit(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
    });
  });

  describe('onTerminalSignal', () => {
    it('exits a second instance immediately', () => {
      const h = harness({ isPrimary: false });
      h.controller.onTerminalSignal();
      expect(h.calls).toEqual(['exit:0']);
    });

    it('records a kill exit and quits once the cleanup finishes', async () => {
      const h = harness();
      h.controller.onTerminalSignal();
      await h.controller.cleanup();
      await Promise.resolve();
      expect(h.flushes[0]?.exit).toBe('kill');
      expect(h.calls).toContain('quit');
      expect(h.calls).toContain('timer');
    });

    it('exits immediately on a second signal', async () => {
      const h = harness();
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onTerminalSignal();
      h.controller.onTerminalSignal();
      expect(h.calls).toContain('exit:0');
      await Promise.resolve();
    });

    it('exits at once when the cleanup already finished', async () => {
      const h = harness();
      await h.controller.cleanup();
      h.controller.onTerminalSignal();
      expect(h.calls).toContain('exit:0');
    });

    it('lets a cleanup already in flight terminate the process', () => {
      const h = harness();
      h.blockStopAll(new Promise(() => undefined));
      void h.controller.cleanup();
      h.calls.length = 0;
      h.controller.onTerminalSignal();
      expect(h.calls).toEqual([]);
    });
  });

  describe('Windows session end', () => {
    it('only saves the snapshot on the advance notice, stopping and quitting nothing', () => {
      let stops = 0;
      const h = harness({
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: () => false,
          runningIds: () => [],
          forceKillAll: () => h.calls.push('forceKillAll'),
          stopAll: () => {
            stops += 1;
            return Promise.resolve({ ok: true, failed: [] });
          },
        },
      });
      h.controller.onSessionEndNotice();
      expect(h.flushes).toEqual([
        {
          exit: 'kill',
          ids: ['cmd:g1:web', 'cmd:g1:api'],
          extras: { actions: [], workflows: [] },
        },
      ]);
      expect(stops).toBe(0);
      expect(h.calls).not.toContain('quit');
      // Written without ending the tracking: a cancelled logoff goes on.
      expect(h.calls).toContain('snapshot');
      // A cancelled logoff leaves everything running, nothing to restore.
      expect(h.controller.phase()).toBe('idle');
    });

    /** A harness whose running services can change after the notice. */
    function noticed(): {
      h: ReturnType<typeof harness>;
      setRunning: (ids: string[]) => void;
      later: (ms: number) => void;
    } {
      let running = ['cmd:g1:web', 'cmd:g1:api'];
      let clock = 0;
      const h = harness({
        now: () => clock,
        runningSet: () => ({ services: running, actions: [], workflows: [] }),
      });
      h.controller.onSessionEndNotice();
      return {
        h,
        setRunning: (ids) => {
          running = ids;
        },
        later: (ms) => {
          clock += ms;
        },
      };
    }

    it('holds the tracker for the minute after a notice, then tracks again', () => {
      const timers: Array<{ fn: () => void; ms: number }> = [];
      let clock = 0;
      const h = harness({
        now: () => clock,
        setTimer: (fn, ms) => timers.push({ fn, ms }),
      });
      const tracked: number[] = [];
      const track = (): void => {
        tracked.push(clock);
      };
      h.controller.whenTracking(track);
      expect(tracked).toEqual([0]); // nothing announced: tracked at once
      h.controller.onSessionEndNotice();
      clock = 10_000;
      h.controller.whenTracking(track);
      h.controller.whenTracking(track);
      expect(tracked).toEqual([0]); // held while the notice stands
      expect(timers).toHaveLength(1); // one re-track, however many asks
      expect(timers[0]?.ms).toBe(50_001);
      // The logoff was cancelled: once the minute is over it tracks again.
      clock = 60_001;
      timers[0]?.fn();
      expect(tracked).toEqual([0, 60_001]);
    });

    it('never tracks once the shutdown began', async () => {
      const h = harness();
      await h.controller.cleanup();
      const track = vi.fn();
      h.controller.whenTracking(track);
      expect(track).not.toHaveBeenCalled();
    });

    it('merges what each window’s notice saw, never dropping the first', () => {
      const { h, setRunning } = noticed(); // the first window: web and api
      setRunning(['cmd:g1:web']); // Windows stopped api meanwhile
      h.controller.onSessionEndNotice(); // the second window's notice
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web', 'cmd:g1:api']);
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd(true);
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web', 'cmd:g1:api']);
    });

    it('forgets a notice older than a minute: that logoff was cancelled', () => {
      const { h, setRunning, later } = noticed();
      setRunning(['cmd:g1:web']); // the user stopped api meanwhile
      later(61_000);
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd(true);
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web']);
    });

    it('brings back at the session end what Windows stopped after the notice', () => {
      const { h, setRunning } = noticed();
      setRunning(['cmd:g1:web']); // api went down with the logoff
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd(true);
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web', 'cmd:g1:api']);
    });

    it('ignores the notice on any other exit', async () => {
      const { h, setRunning } = noticed();
      // The logoff was cancelled, and the user stopped api before quitting.
      setRunning(['cmd:g1:web']);
      h.controller.onTerminalSignal();
      await h.controller.cleanup();
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web']);
    });

    it('keeps a Windows service in its job in the snapshot: it ends with DevBar', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const h = harness({
        processManager: {
          shutdown: () => undefined,
          endsWithDevBar: (id) => id === 'cmd:g1:web',
          runningIds: () => [],
          forceKillAll: () => undefined,
          stopAll: () =>
            Promise.resolve({
              ok: false,
              failed: ['cmd:g1:web', 'cmd:g1:api'],
            }),
        },
      });
      h.controller.onTerminalSignal();
      await h.controller.cleanup();
      // api may outlive DevBar (no job): left out; web dies with it: kept.
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:web']);
      error.mockRestore();
    });

    it('drops only the survivors from what the notice saw', async () => {
      const { h, setRunning } = noticed();
      setRunning(['cmd:g1:web']);
      h.setStopAll({ ok: false, failed: ['cmd:g1:web'] });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      h.controller.onSessionEnd(true);
      await h.controller.cleanup();
      expect(h.flushes.at(-1)?.ids).toEqual(['cmd:g1:api']);
      error.mockRestore();
    });

    it('restores nothing after the notice when an update said not to', async () => {
      const { h } = noticed();
      h.controller.markUpdateExit(false);
      await h.controller.cleanup();
      expect(h.flushes.at(-1)).toMatchObject({ exit: 'update', ids: [] });
    });

    it('leaves an update exit alone on the notice and at the end', () => {
      const h = harness();
      h.controller.markUpdateExit(true);
      h.controller.onSessionEndNotice();
      expect(h.flushes).toEqual([]);
      h.controller.onSessionEnd(true);
      expect(h.flushes[0]?.exit).toBe('update');
    });

    it('forces the trees down once, however many windows hear the end', () => {
      const h = harness();
      h.blockStopAll(new Promise(() => undefined));
      h.controller.onSessionEnd(true);
      h.controller.onSessionEnd(true);
      expect(h.calls.filter((c) => c === 'forceKillAll')).toHaveLength(1);
      expect(h.flushes[0]?.exit).toBe('kill');
    });
  });

  describe('routeExits', () => {
    type Listener = (...args: never[]) => void;
    function emitters(platform: NodeJS.Platform = 'linux') {
      const on =
        (into: Map<string, Listener>) => (event: string, l: Listener) =>
          into.set(event, l);
      const app = new Map<string, Listener>();
      const proc = new Map<string, Listener>();
      const power = new Map<string, Listener>();
      const win = new Map<string, Listener>();
      return {
        app,
        proc,
        power,
        win,
        emitters: {
          app: { on: on(app), whenReady: () => Promise.resolve() },
          process: { on: on(proc), platform },
          powerMonitor: { on: on(power) },
        },
        createWindow: () =>
          (
            app.get('browser-window-created') as (
              e: unknown,
              w: unknown,
            ) => void
          )({}, { on: on(win) }),
      };
    }

    it('sends every way out through the controller', async () => {
      const seen: string[] = [];
      const controller = {
        ...harness().controller,
        onBeforeQuit: () => seen.push('before-quit'),
        onTerminalSignal: () => seen.push('signal'),
        onSessionEnd: (final?: boolean) =>
          seen.push(final ? 'session-end:final' : 'session-end'),
        onSessionEndNotice: () => seen.push('session-end:notice'),
      };
      const e = emitters();
      routeExits(controller, e.emitters);
      (e.app.get('before-quit') as (event: unknown) => void)({
        preventDefault: () => undefined,
      });
      (e.proc.get('SIGINT') as () => void)();
      (e.proc.get('SIGTERM') as () => void)();
      e.createWindow();
      (e.win.get('query-session-end') as () => void)();
      (e.win.get('session-end') as () => void)();
      await Promise.resolve();
      const preventDefault = vi.fn();
      (e.power.get('shutdown') as (event: unknown) => void)({ preventDefault });
      expect(preventDefault).toHaveBeenCalled();
      expect(seen).toEqual([
        'before-quit',
        'signal',
        'signal',
        'session-end:notice',
        'session-end:final',
        'session-end',
      ]);
    });

    it.each(['darwin', 'win32'] as const)(
      'listens to no powerMonitor shutdown on %s',
      async (platform) => {
        const e = emitters(platform);
        routeExits(harness().controller, e.emitters);
        await Promise.resolve();
        // On macOS it fires for every quit, the tray's «Salir» included.
        expect(e.power.has('shutdown')).toBe(false);
      },
    );
  });

  describe('defaults', () => {
    it('falls back to a real timer', async () => {
      const h = harness({ setTimer: undefined, forceExitDelayMs: 1 });
      h.controller.onTerminalSignal();
      await h.controller.cleanup();
      await Promise.resolve();
      expect(h.calls).toContain('quit');
    });
  });
});
