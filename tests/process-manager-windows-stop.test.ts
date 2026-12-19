import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { normalizeGroup } from '../src/groups-model.js';
import { makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';

/**
 * On Windows a stopped service exits with a plain code — taskkill sends no
 * signal — so only `killRequested` tells the exit handler the stop was
 * DevBar's. A graceful stop must read as «stopped», never as a crash.
 */
const mocks = vi.hoisted(() => ({
  child: null as null | EventEmitter,
  softStops: 0,
  /** The service's job: null when job objects are unavailable. */
  job: null as null | {
    empty: boolean | null;
    terminated: number;
    closed: number;
  },
  /** Roots handed to the tree-based forced stop. */
  forcedTrees: [] as number[],
}));

vi.mock('../src/process/windows-job.js', () => ({
  windowsJobs: () => {
    const job = mocks.job;
    if (!job) return null;
    return () => ({
      empty: () => job.empty,
      terminate: () => {
        job.terminated += 1;
      },
      close: () => {
        job.closed += 1;
      },
    });
  },
}));

vi.mock('../src/platform.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/platform.js')>()),
  isWin: true,
}));

vi.mock('node:child_process', async (importActual) => ({
  ...(await importActual<typeof import('node:child_process')>()),
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      pid: number;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 4242;
    mocks.child = child;
    return child;
  },
}));

vi.mock('../src/process/spawn.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/process/spawn.js')>()),
  // The soft stop worked: the service exits on its own with code 1.
  killGroup: (_c: unknown, _s: string, onSent?: (sent: boolean) => void) => {
    mocks.softStops += 1;
    onSent?.(true);
    queueMicrotask(() => {
      const root = mocks.child as (EventEmitter & { exitCode?: number }) | null;
      if (root) root.exitCode = 1;
      root?.emit('exit', 1, null);
    });
    return null;
  },
  forceKillTrees: (children: ReadonlyArray<{ pid?: number }>) => {
    for (const { pid } of children) if (pid) mocks.forcedTrees.push(pid);
  },
}));

const { ProcessManager } = await import('../src/process-manager.js');

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'G',
  path: '/tmp',
  env: [],
  commands: [{ id: 'c1', name: 'Dev', command: 'true', env: [] }],
  actions: [],
  preSteps: [],
});

describe('src/process-manager.ts — a Windows stop', () => {
  it('logs the exit as a stop and records no error', async () => {
    const pm = new ProcessManager({
      getGroup: () => GROUP,
      listGroups: () => [GROUP],
      getGlobalSettings: () =>
        ({ interactiveTerminal: false }) as GlobalSettings,
    });
    const id = makeCommandId('g1', 'c1');
    pm.start(id);
    await expect(pm.stop(id)).resolves.toEqual({ ok: true });
    // Its Ctrl+C ended it: no taskkill to name.
    expect(pm.getLogs(id).at(-1)?.line).toBe('■ stopped');
    expect(pm.getState(id)).toMatchObject({
      status: 'stopped',
      lastError: null,
    });
  });

  it('joins a stop already under way instead of starting a second', async () => {
    const pm = new ProcessManager({
      getGroup: () => GROUP,
      listGroups: () => [GROUP],
      getGlobalSettings: () =>
        ({ interactiveTerminal: false }) as GlobalSettings,
    });
    const id = makeCommandId('g1', 'c1');
    pm.start(id);
    mocks.softStops = 0;
    const first = pm.stop(id);
    const second = pm.stop(id); // a double click
    expect(second).toBe(first);
    await first;
    expect(mocks.softStops).toBe(1);
  });

  it('reads «stopping» until it exits, and starts nothing meanwhile', async () => {
    const pm = new ProcessManager({
      getGroup: () => GROUP,
      listGroups: () => [GROUP],
      getGlobalSettings: () =>
        ({ interactiveTerminal: false }) as GlobalSettings,
    });
    const id = makeCommandId('g1', 'c1');
    pm.start(id);
    const child = mocks.child;
    const stopped = pm.stop(id);
    expect(pm.getState(id).status).toBe('stopping');
    expect(pm.start(id)).toEqual({
      ok: false,
      error: 'Todavía se está deteniendo',
    });
    expect(mocks.child).toBe(child); // no second copy on the same port
    await stopped;
    expect(pm.getState(id).status).toBe('stopped');
  });

  describe('with a job object', () => {
    function manager(): InstanceType<typeof ProcessManager> {
      return new ProcessManager({
        getGroup: () => GROUP,
        listGroups: () => [GROUP],
        getGlobalSettings: () =>
          ({ interactiveTerminal: false }) as GlobalSettings,
      });
    }

    it('stays «stopping» until its job is empty, even once the root exited', async () => {
      mocks.job = { empty: false, terminated: 0, closed: 0 };
      const pm = manager();
      const id = makeCommandId('g1', 'c1');
      pm.start(id);
      let done = false;
      const stopped = pm.stop(id).then((result) => {
        done = true;
        return result;
      });
      // The root exits; a `start /b` child of it is still running.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      expect(pm.getState(id).status).toBe('stopping');
      mocks.job.empty = true;
      await expect(stopped).resolves.toEqual({ ok: true });
      expect(pm.getState(id).status).toBe('stopped');
      expect(mocks.job.closed).toBe(1);
      mocks.job = null;
    });

    it('ends a job at once at the session end, with no tree walk', () => {
      mocks.job = { empty: false, terminated: 0, closed: 0 };
      mocks.forcedTrees.length = 0;
      const pm = manager();
      pm.start(makeCommandId('g1', 'c1'));
      pm.forceKillAll();
      expect(mocks.job.terminated).toBe(1);
      expect(mocks.forcedTrees).toEqual([]);
      mocks.job = null;
    });

    it('falls back to the tree walk for a service with no job', () => {
      mocks.forcedTrees.length = 0;
      const pm = manager();
      pm.start(makeCommandId('g1', 'c1'));
      pm.forceKillAll();
      expect(mocks.forcedTrees).toEqual([4242]);
    });
  });
});
