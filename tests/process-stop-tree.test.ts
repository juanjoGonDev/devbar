import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { WindowsJob } from '../src/process/windows-job.js';

/**
 * The stop of one service, on fake timers: with a job it is done when the
 * job is EMPTY (a root that exits early is not enough) and the job is
 * terminated at the grace; without one, the root's exit decides and the
 * tree is killed by its root.
 */
const mocks = vi.hoisted(() => ({
  signals: [] as string[],
  released: [] as number[],
  softError: null as Error | null,
  /** Hold the helper's answer: the test calls `sentAnswer` itself. */
  holdSent: false,
  sentAnswer: null as null | ((sent: boolean) => void),
}));

vi.mock('../src/process/spawn.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/process/spawn.js')>()),
  killGroup: (
    _child: unknown,
    signal: string,
    onSent?: (sent: boolean) => void,
  ) => {
    mocks.signals.push(signal);
    if (signal !== 'SIGTERM') return null;
    if (mocks.softError) return mocks.softError;
    // The Ctrl+C helper answers later, or never, when the test holds it.
    if (mocks.holdSent) mocks.sentAnswer = onSent ?? null;
    else onSent?.(true);
    return null;
  },
  releaseSoftKill: (pid: number) => {
    mocks.released.push(pid);
  },
}));

const { stopTree } = await import('../src/process/stop-tree.js');

type FakeRoot = EventEmitter & {
  pid: number;
  exitCode: number | null;
  signalCode: string | null;
};

function fakeChild(): ChildProcessWithoutNullStreams {
  const child = new EventEmitter() as FakeRoot;
  child.pid = 4242;
  child.exitCode = null;
  child.signalCode = null;
  return child as unknown as ChildProcessWithoutNullStreams;
}

/** The root exits, the way node reports it: codes set, then the event. */
function rootExits(
  child: ChildProcessWithoutNullStreams,
  code: number | null,
  signal: string | null = null,
): void {
  const root = child as unknown as FakeRoot;
  root.exitCode = code;
  root.signalCode = signal;
  root.emit('exit', code, signal);
}

function fakeJob(root?: ChildProcessWithoutNullStreams): WindowsJob & {
  state: { empty: boolean | null; terminated: number };
} {
  const state = { empty: false as boolean | null, terminated: 0 };
  return {
    state,
    empty: () => state.empty,
    terminate: () => {
      state.terminated += 1;
      state.empty = true; // every process of it ends at once, root included
      if (root) rootExits(root, 1);
    },
    close: () => undefined,
  };
}

describe('src/process/stop-tree.ts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.signals.length = 0;
    mocks.released.length = 0;
    mocks.softError = null;
    mocks.holdSent = false;
    mocks.sentAnswer = null;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Whether `promise` settled by now. */
  async function settled(promise: Promise<unknown>): Promise<boolean> {
    let done = false;
    void promise.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    return done;
  }

  it('is done when the job empties, not when the root exits', async () => {
    const child = fakeChild();
    const job = fakeJob();
    const stopping = stopTree(child, job);
    expect(mocks.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(1_000);
    rootExits(child, 0); // the root went; a child of it did not
    expect(await settled(stopping)).toBe(false);
    job.state.empty = true; // that child finished too
    await vi.advanceTimersByTimeAsync(200);
    await expect(stopping).resolves.toEqual({ ok: true });
    expect(job.state.terminated).toBe(0);
    expect(mocks.released).toContain(4242);
  });

  it('ends the Ctrl+C helper as soon as the root exits, job or not', async () => {
    const child = fakeChild();
    const stopping = stopTree(child, fakeJob());
    rootExits(child, 0); // a child of it still runs
    expect(mocks.released).toEqual([4242]);
    expect(await settled(stopping)).toBe(false);
  });

  it('waits for the root’s exit to be told even when the job emptied first', async () => {
    const child = fakeChild();
    const job = fakeJob();
    const stopping = stopTree(child, job);
    job.state.empty = true; // Windows emptied the job; node has not told yet
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled(stopping)).toBe(false);
    rootExits(child, 1);
    await expect(stopping).resolves.toEqual({ ok: true });
  });

  it('terminates the whole job at the grace, never walking a tree', async () => {
    const child = fakeChild();
    const job = fakeJob(child);
    const stopping = stopTree(child, job);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(job.state.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(job.state.terminated).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(stopping).resolves.toEqual({ ok: true });
    expect(mocks.signals).toEqual(['SIGTERM']);
  });

  it('gives up a second and a half after the forced stop', async () => {
    const job = fakeJob();
    job.terminate = () => undefined; // nothing it held would die
    const stopping = stopTree(fakeChild(), job);
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(stopping).resolves.toEqual({
      ok: false,
      error: 'No se pudo detener: queda algún proceso',
    });
  });

  it('without a job, follows the root: its exit, or its tree killed at the grace', async () => {
    const child = fakeChild();
    const stopping = stopTree(child, null);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.signals).toEqual(['SIGTERM', 'SIGKILL']);
    rootExits(child, null, 'SIGKILL');
    await expect(stopping).resolves.toEqual({ ok: true });
  });

  it('falls back to the root when the job cannot be read', async () => {
    const child = fakeChild();
    const job = fakeJob();
    job.state.empty = null;
    const stopping = stopTree(child, job);
    rootExits(child, 0);
    await expect(stopping).resolves.toEqual({ ok: true });
  });

  it('sends nothing for a child already forced down, only waiting for it', async () => {
    const child = fakeChild();
    const stopping = stopTree(child, null, true);
    await vi.advanceTimersByTimeAsync(5_000); // not even at the grace
    expect(mocks.signals).toEqual([]);
    rootExits(child, 1);
    await expect(stopping).resolves.toEqual({ ok: true });
  });

  it('starts the grace when Ctrl+C was sent, not when its helper launched', async () => {
    mocks.holdSent = true;
    const child = fakeChild();
    const job = fakeJob(child);
    const stopping = stopTree(child, job);
    await vi.advanceTimersByTimeAsync(3_000); // the helper is still starting
    mocks.sentAnswer?.(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(job.state.terminated).toBe(0); // a full 5 s from the event
    await vi.advanceTimersByTimeAsync(1);
    expect(job.state.terminated).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(stopping).resolves.toEqual({ ok: true });
  });

  it('forces the stop at once, saying so, when Ctrl+C never got through', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.holdSent = true;
    const child = fakeChild();
    const job = fakeJob(child);
    const stopping = stopTree(child, job, false, 'cmd:g1:web');
    await vi.advanceTimersByTimeAsync(4_000);
    mocks.sentAnswer?.(false); // failed, timed out, or never said `sent`
    expect(job.state.terminated).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cmd:g1:web'));
    await vi.advanceTimersByTimeAsync(200);
    await expect(stopping).resolves.toEqual({ ok: true });
    warn.mockRestore();
  });

  it('returns an error when the stop signal cannot be sent', async () => {
    mocks.softError = new Error('signal setup EMFILE');
    await expect(stopTree(fakeChild(), fakeJob())).resolves.toEqual({
      ok: false,
      error: 'No se pudo detener: signal setup EMFILE',
    });
  });
});
