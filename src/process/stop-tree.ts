/**
 * How one service is stopped: the graceful stop first, the forced one after
 * the grace (see the timeline in ./spawn.ts). Kept apart from
 * `ProcessManager` so the timing is a plain function tests drive with a
 * fake job and fake timers.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  killGroup,
  releaseSoftKill,
  STOP_GIVE_UP_MS,
  STOP_GRACE_MS,
} from './spawn.js';
import type { WindowsJob } from './windows-job.js';

export interface StopResult {
  ok: boolean;
  error?: string | undefined;
}

/** How often a stop checks whether its service's job has emptied. */
const JOB_POLL_MS = 200;

/** The root has exited, as node already told (its exit event delivered). */
export const rootExited = (child: {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
}): boolean => child.exitCode != null || child.signalCode != null;

/**
 * Stops `child`'s service. It is gone once its job is EMPTY — every process
 * it started, a root that exited early included — or, without a job, once
 * its root exited. At the grace the job is terminated (without one, the
 * root's tree gets SIGKILL / `taskkill /T /F`). Fails with the error that
 * made the stop impossible, or at the give-up.
 */
export function stopTree(
  child: ChildProcessWithoutNullStreams,
  job: WindowsJob | null,
  /** Already forced down (the session end): nothing is sent, only waited. */
  forced = false,
): Promise<StopResult> {
  return new Promise((resolve) => {
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (result: StopResult): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      // Its Ctrl+C helper has nothing left to do.
      if (child.pid != null) releaseSoftKill(child.pid);
      resolve(result);
    };
    timers.push(
      setTimeout(() => {
        if (job) job.terminate();
        else if (!forced) killGroup(child, 'SIGKILL');
      }, STOP_GRACE_MS),
      // Both kill attempts failed: resolve instead of hanging until the
      // shutdown deadline — the caller sees the failure, and the log line
      // from killGroup says why.
      setTimeout(
        () =>
          finish({ ok: false, error: 'child still alive after forced kill' }),
        STOP_GIVE_UP_MS,
      ),
    );
    if (job)
      timers.push(
        // Only once its root's exit was told too: the exit handler must run
        // first, or what it reports (an action's `done`) would be lost.
        setInterval(() => {
          if (rootExited(child) && job.empty() === true) finish({ ok: true });
        }, JOB_POLL_MS),
      );
    if (rootExited(child)) {
      // The root is gone, and its pid may be another process's by now:
      // only the job can still be reached, and nothing in it is asked.
      if (!job) finish({ ok: true });
      else job.terminate();
      return;
    }
    // The root's exit ends the stop unless its job still holds processes
    // (a job that cannot be read falls back to the root).
    child.once('exit', () => {
      // Its Ctrl+C helper must not attach to a pid Windows may reuse now.
      if (child.pid != null) releaseSoftKill(child.pid);
      if (job?.empty() !== false) finish({ ok: true });
    });
    if (forced) return; // no Ctrl+C helper racing the forced kill
    const error = killGroup(child, 'SIGTERM');
    if (error) finish({ ok: false, error: error.message });
  });
}
