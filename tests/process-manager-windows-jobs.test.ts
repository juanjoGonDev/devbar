import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { normalizeGroup } from '../src/groups-model.js';
import { makeActionId, makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';

/**
 * A Windows stop waits until the service's JOB is empty, not just for its
 * root, and a dead root's pid is never signalled again. A root that exits
 * on its own settles the service, leaving whatever it started alone.
 */
type FakeChild = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  pid: number;
  exitCode: number | null;
};

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  children: [] as EventEmitter[],
  /** Signals sent through the pid (soft stop, tree kill). */
  signals: [] as string[],
  /** The soft stop makes the root exit (with code 1) on its own. */
  rootObeys: true,
  job: null as null | {
    empty: boolean | null;
    terminated: number;
    closed: number;
    /** How often it was asked whether it is empty. */
    reads: number;
  },
}));

vi.mock('../src/platform.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/platform.js')>()),
  isWin: true,
}));

vi.mock('../src/process/windows-job.js', () => ({
  windowsJobs: () => {
    mocks.order.push('load');
    const job = mocks.job;
    if (!job) return null;
    return () => ({
      empty: () => {
        job.reads += 1;
        return job.empty;
      },
      terminate: () => {
        job.terminated += 1;
      },
      close: () => {
        job.closed += 1;
      },
    });
  },
}));

vi.mock('node:child_process', async (importActual) => ({
  ...(await importActual<typeof import('node:child_process')>()),
  spawn: () => {
    mocks.order.push('spawn');
    const child = new EventEmitter() as FakeChild;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 4242 + mocks.children.length;
    child.exitCode = null;
    mocks.children.push(child);
    return child;
  },
}));

/** The root exits, the way node reports it. */
function rootExits(child: EventEmitter | undefined, code: number): void {
  const root = child as FakeChild;
  root.exitCode = code;
  root.emit('exit', code, null);
}

vi.mock('../src/process/spawn.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/process/spawn.js')>()),
  killGroup: (child: EventEmitter, signal: string) => {
    mocks.signals.push(signal);
    if (signal === 'SIGTERM' && mocks.rootObeys)
      queueMicrotask(() => rootExits(child, 1));
    return null;
  },
  forceKillTrees: () => undefined,
}));

const { ProcessManager } = await import('../src/process-manager.js');
const { runOne } = await import('../src/pre-script/run-one.js');

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'G',
  path: '/tmp',
  env: [],
  commands: [{ id: 'c1', name: 'Dev', command: 'true', env: [] }],
  actions: [{ id: 'a1', name: 'Build', command: 'true', env: [] }],
  preScripts: [{ id: 's1', name: 'Migrar', command: 'true', timeoutMs: 1_000 }],
});
const CMD = makeCommandId('g1', 'c1');
const ACT = makeActionId('g1', 'a1');

function manager(): InstanceType<typeof ProcessManager> {
  return new ProcessManager({
    getGroup: () => GROUP,
    listGroups: () => [GROUP],
    getGlobalSettings: () => ({}) as GlobalSettings,
  });
}

describe('src/process-manager.ts — Windows service jobs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.order.length = 0;
    mocks.children.length = 0;
    mocks.signals.length = 0;
    mocks.rootObeys = true;
    mocks.job = { empty: false, terminated: 0, closed: 0, reads: 0 };
  });
  afterEach(() => {
    vi.useRealTimers();
    mocks.job = null;
  });

  it('loads the job API before the first spawn', () => {
    manager().start(CMD);
    expect(mocks.order).toEqual(['load', 'spawn']);
  });

  it('keeps a stopped action stopping until its job drains, then reports it done', async () => {
    const pm = manager();
    const done: string[] = [];
    pm.on('action:done', ({ processId }) => done.push(processId));
    pm.start(ACT);
    const stopped = pm.stop(ACT);
    await vi.advanceTimersByTimeAsync(300); // the root exited; a child not
    expect(pm.getState(ACT).status).toBe('stopping');
    expect(done).toEqual([]);
    expect(pm.start(ACT).ok).toBe(false); // its port is not free yet
    if (mocks.job) mocks.job.empty = true;
    await vi.advanceTimersByTimeAsync(200);
    await expect(stopped).resolves.toEqual({ ok: true });
    expect(pm.getState(ACT).status).toBe('done');
    expect(done).toEqual([ACT]);
    // A new run is its own: it runs, and its own exit is reported.
    expect(pm.start(ACT).ok).toBe(true);
    expect(pm.getState(ACT)).toMatchObject({ status: 'running' });
    rootExits(mocks.children[1], 0);
    expect(done).toEqual([ACT, ACT]);
    expect(pm.getState(ACT).status).toBe('done');
  });

  it('still reports an action done when its job empties before its exit is told', async () => {
    mocks.rootObeys = false;
    const pm = manager();
    const done: string[] = [];
    pm.on('action:done', ({ processId }) => done.push(processId));
    pm.start(ACT);
    const stopped = pm.stop(ACT);
    if (mocks.job) mocks.job.empty = true; // Windows emptied the job…
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pm.getState(ACT).status).toBe('stopping');
    rootExits(mocks.children[0], 1); // …and node tells the exit afterwards
    await expect(stopped).resolves.toEqual({ ok: true });
    expect(pm.getState(ACT).status).toBe('done');
    expect(done).toEqual([ACT]);
  });

  it('ends a pre-script stopped by its timeout', async () => {
    mocks.rootObeys = false;
    const pm = manager();
    const ran = runOne(
      { groupId: 'g1', scriptId: 's1' },
      {
        runId: 1,
        aggregatorId: 'pre:agg',
        cancelled: false,
        childPids: new Set(),
        doneScripts: 0,
        totalScripts: 1,
        status: 'running',
        _timedOutScripts: new Set(),
      },
      {
        processManager: pm,
        configStore: {
          getGroup: () => GROUP,
          getPipeline: () => ({ blocks: [], edges: [] }),
        },
        pushAggregatorLog: () => undefined,
        pushScriptLog: () => undefined,
        confirmScript: undefined,
      },
    );
    await vi.advanceTimersByTimeAsync(1_000); // timed out: stopped
    if (mocks.job) mocks.job.empty = true;
    await vi.advanceTimersByTimeAsync(400);
    rootExits(mocks.children[0], 1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(ran).resolves.toMatchObject({ ok: false, code: 1 });
  });

  it('never makes a dead root «running» again when its stop gives up', async () => {
    const pm = manager();
    pm.start(CMD);
    if (mocks.job) mocks.job.terminated = 0;
    const stopped = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // the job never emptied
    await expect(stopped).resolves.toMatchObject({ ok: false });
    expect(pm.getState(CMD).status).toBe('stopping');
    // A later stop reaches the job only: the dead root's pid may be reused.
    mocks.signals.length = 0;
    void pm.stop(CMD);
    expect(mocks.signals).toEqual([]);
    expect(mocks.job?.terminated).toBe(2); // at the grace, and now
    if (mocks.job) mocks.job.empty = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pm.getState(CMD).status).toBe('stopped');
    expect(mocks.job?.closed).toBeGreaterThan(0);
  });

  it('settles a command whose root exited on its own, leaving its job alone', () => {
    const pm = manager();
    pm.start(CMD);
    rootExits(mocks.children[0], 3); // a wrapper that started a daemon
    expect(pm.getState(CMD)).toMatchObject({
      status: 'stopped',
      lastError: 'exited with code 3',
      lastExitCode: null,
    });
    // Let go of, never ended: the daemon it left is the user's.
    expect(mocks.job).toMatchObject({ closed: 1, terminated: 0 });
  });

  it('keeps a service whose job never drains through stopAll, then stops waiting on it', async () => {
    const pm = manager();
    pm.start(CMD);
    const stopped = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // gave up: dead root, live job
    await stopped;
    // stopAll gives up on it again, and must not forget the live job.
    const all = pm.stopAll();
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(all).resolves.toMatchObject({ ok: false, failed: [CMD] });
    expect(pm.getState(CMD).status).toBe('stopping');
    expect(pm.getState(CMD).child).not.toBeNull();
    // Once another stop settles it, the old wait lets go and stops asking.
    if (mocks.job) mocks.job.empty = true;
    const last = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(200);
    await expect(last).resolves.toEqual({ ok: true });
    expect(pm.getState(CMD).status).toBe('stopped');
    if (mocks.job) mocks.job.empty = false; // what the old wait would see
    await vi.advanceTimersByTimeAsync(1_000);
    const reads = mocks.job?.reads;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.job?.reads).toBe(reads);
    expect(mocks.job?.closed).toBeGreaterThan(0);
  });

  it('lets go of the job of an action that finished, or never started', () => {
    const pm = manager();
    pm.start(ACT);
    rootExits(mocks.children[0], 0);
    expect(mocks.job?.closed).toBe(1);
    pm.start(CMD);
    mocks.children[1]?.emit('error', new Error('spawn ENOENT'));
    expect(mocks.job?.closed).toBe(2);
  });
});
