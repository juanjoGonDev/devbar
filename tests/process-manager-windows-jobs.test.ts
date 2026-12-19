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
        return job.closed > 0 ? null : job.empty; // a closed job says nothing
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
  killGroup: (
    child: EventEmitter,
    signal: string,
    onSent?: (sent: boolean) => void,
  ) => {
    mocks.signals.push(signal);
    onSent?.(true);
    if (signal === 'SIGTERM' && mocks.rootObeys)
      queueMicrotask(() => rootExits(child, 1));
    return null;
  },
  forceKillTrees: () => undefined,
}));

const { ProcessManager } = await import('../src/process-manager.js');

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
    getGlobalSettings: () => ({ interactiveTerminal: false }) as GlobalSettings,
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

  it('never makes a dead root «running» again when its stop gives up', async () => {
    const pm = manager();
    pm.start(CMD);
    if (mocks.job) mocks.job.terminated = 0;
    const stopped = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // the job never emptied
    await expect(stopped).resolves.toMatchObject({ ok: false });
    expect(pm.getState(CMD).status).toBe('stopping');
    expect(pm.getState(CMD).lastError).not.toBeNull(); // stuck: retry offered
    // A later stop reaches the job only: the dead root's pid may be reused.
    mocks.signals.length = 0;
    void pm.stop(CMD);
    // A retry under way reads «Deteniendo…», not the stuck state.
    expect(pm.getState(CMD)).toMatchObject({
      status: 'stopping',
      lastError: null,
    });
    expect(mocks.signals).toEqual([]);
    expect(mocks.job?.terminated).toBe(2); // at the grace, and now
    if (mocks.job) mocks.job.empty = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pm.getState(CMD).status).toBe('stopped');
    expect(mocks.job?.closed).toBeGreaterThan(0);
  });

  it('says in the log of a service whose root exited that a retry forces what is left', async () => {
    const pm = manager();
    pm.start(CMD);
    const stopped = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // the job never emptied
    await expect(stopped).resolves.toMatchObject({ ok: false });
    expect(pm.getLogs(CMD).at(-1)).toMatchObject({
      stream: 'sys',
      line: '■ No se pudo detener del todo: queda algún proceso. Pulsa «Forzar la detención» para terminarlo.',
    });
  });

  it('says nothing is stuck when the job drained just as the stop gave up', async () => {
    const pm = manager();
    pm.start(CMD);
    const stopped = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_400); // the last poll saw it busy
    if (mocks.job) mocks.job.empty = true;
    await vi.advanceTimersByTimeAsync(100); // the give-up, before the next poll
    await expect(stopped).resolves.toMatchObject({ ok: false });
    expect(pm.getState(CMD).status).toBe('stopped');
    expect(pm.getLogs(CMD).map((entry) => entry.line)).not.toContain(
      '■ No se pudo detener del todo: queda algún proceso. Pulsa «Forzar la detención» para terminarlo.',
    );
  });

  it('settles a service as its exit said when a second stop ends what the first could not', async () => {
    const pm = manager();
    pm.start(CMD);
    const first = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // gave up: dead root, live job
    await first;
    expect(pm.getState(CMD).lastError).toBe(
      'No se pudo detener: queda algún proceso',
    );
    if (mocks.job) mocks.job.empty = true;
    const second = pm.stop(CMD); // the job is terminated, and drains
    await vi.advanceTimersByTimeAsync(200);
    await expect(second).resolves.toEqual({ ok: true });
    // What its root's exit said, not a bare «stopped».
    expect(pm.getState(CMD)).toMatchObject({
      status: 'stopped',
      lastError: null,
    });
    expect(pm.getState(CMD).lastFinishedAt).not.toBeNull();
  });

  it('lets a retry end when the drain wait settled the service first', async () => {
    const pm = manager();
    pm.start(CMD);
    const first = pm.stop(CMD);
    await vi.advanceTimersByTimeAsync(6_500); // gave up: the drain wait runs
    await first;
    await vi.advanceTimersByTimeAsync(850);
    const retry = pm.stop(CMD); // its own check runs every 200 ms from here
    await vi.advanceTimersByTimeAsync(100);
    if (mocks.job) mocks.job.empty = true;
    // The drain wait (each second since the give-up) sees it first, settles
    // and lets go of the job; the retry then reads a closed job as drained.
    await vi.advanceTimersByTimeAsync(300);
    await expect(retry).resolves.toEqual({ ok: true });
    expect(pm.getState(CMD).status).toBe('stopped');
  });

  it('keeps one drain wait per service however many stops gave up', async () => {
    const pm = manager();
    pm.start(CMD);
    for (let tries = 0; tries < 3; tries += 1) {
      const stopping = pm.stop(CMD);
      await vi.advanceTimersByTimeAsync(6_500); // each gives up
      await stopping;
    }
    const reads = mocks.job?.reads ?? 0;
    await vi.advanceTimersByTimeAsync(5_000);
    // One read a second: a single wait, not one per failed stop.
    expect((mocks.job?.reads ?? 0) - reads).toBe(5);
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

  it('gives actions and pre-scripts no job: what they launch outlives them', async () => {
    const pm = manager();
    const done: string[] = [];
    pm.on('action:done', ({ processId }) => done.push(processId));
    pm.start(ACT);
    const stopped = pm.stop(ACT);
    await vi.advanceTimersByTimeAsync(0); // its root exits on the soft stop
    await expect(stopped).resolves.toEqual({ ok: true });
    expect(done).toEqual([ACT]); // done at its root's exit, job or not
    expect(mocks.job).toMatchObject({ terminated: 0, closed: 0 });
  });

  it('stops what the session end forced without a second, soft stop', () => {
    const pm = manager();
    pm.start(CMD);
    pm.forceKillAll();
    void pm.stopAll(); // the cleanup that follows
    expect(mocks.signals).toEqual([]); // no Ctrl+C helper, no taskkill
    expect(mocks.job?.terminated).toBe(1);
  });

  it('says which of what runs ends with DevBar anyway: services in a job', () => {
    const pm = manager();
    pm.start(CMD);
    pm.start(ACT);
    expect(pm.endsWithDevBar(CMD)).toBe(true);
    expect(pm.endsWithDevBar(ACT)).toBe(false);
    expect(pm.endsWithDevBar('cmd:g1:none')).toBe(false);
  });

  it('lets go of the job of a service that never started', () => {
    const pm = manager();
    pm.start(CMD);
    mocks.children[0]?.emit('error', new Error('spawn ENOENT'));
    expect(mocks.job?.closed).toBe(1);
  });
});
