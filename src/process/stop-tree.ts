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

/** The stop's error once even the forced stop left something running. */
const STOP_GAVE_UP_ERROR = 'No se pudo detener: queda algún proceso';

export interface StopResult {
  ok: boolean;
  error?: string | undefined;
  cancelled?: boolean;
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
  /** How the logs name it. */
  name = `pid ${String(child.pid)}`,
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
    const force = (): void => {
      if (job) job.terminate();
      else if (!forced) killGroup(child, 'SIGKILL');
    };
    /** The forced stop `after` ms from now (at once for 0), and the give-up
     *  a second and a half after it. */
    const escalate = (after: number): void => {
      if (after === 0) force();
      else timers.push(setTimeout(force, after));
      // Both kill attempts failed: resolve instead of hanging until the
      // shutdown deadline — the caller sees the failure, and the log line
      // from killGroup says why.
      timers.push(
        setTimeout(
          () => finish({ ok: false, error: STOP_GAVE_UP_ERROR }),
          after + STOP_GIVE_UP_MS - STOP_GRACE_MS,
        ),
      );
    };
    if (job)
      timers.push(
        // Only once its root's exit was told too: the exit handler must run
        // first, or what it reports (an action's `done`) would be lost. A
        // job let go of meanwhile (another stop settled it) counts as empty.
        setInterval(() => {
          if (rootExited(child) && job.empty() !== false) finish({ ok: true });
        }, JOB_POLL_MS),
      );
    if (rootExited(child)) {
      // The root is gone, and its pid may be another process's by now:
      // only the job can still be reached, and nothing in it is asked.
      if (!job) finish({ ok: true });
      else escalate(0);
      return;
    }
    // The root's exit ends the stop unless its job still holds processes
    // (a job that cannot be read falls back to the root).
    child.once('exit', () => {
      // Its Ctrl+C helper must not attach to a pid Windows may reuse now.
      if (child.pid != null) releaseSoftKill(child.pid);
      if (job?.empty() !== false) finish({ ok: true });
    });
    // No Ctrl+C helper racing the forced kill: only the wait.
    if (forced) return escalate(STOP_GRACE_MS);
    // The grace counts from the moment Ctrl+C was actually sent.
    const error = killGroup(child, 'SIGTERM', (sent) => {
      if (settled) return;
      if (sent || rootExited(child)) return escalate(STOP_GRACE_MS);
      console.warn(`Ctrl+C did not reach ${name}: forcing its stop`);
      escalate(0);
    });
    if (error)
      finish({ ok: false, error: `No se pudo detener: ${error.message}` });
  });
}
