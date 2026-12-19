/**
 * The job of each running service (commands only), and what to do once it
 * drains: a Windows job object, or off Windows the service's own process
 * group (it is spawned detached, the leader of a group of its own). A STOP is done when the root has exited AND the job holds
 * no process any more. A root that exits on its own settles the service at
 * once and the job is let go of, not ended: whatever it left running (a
 * wrapper's `start /b` server, a turbo or Gradle daemon) stays — a known
 * limitation, the user's to stop.
 */
import { isPtyChild } from './pty-child.js';
import { isWin } from '../platform.js';
import {
  windowsJobs,
  type JobFactory,
  type WindowsJob,
} from './windows-job.js';

/** How often a service whose root left processes behind checks its job. */
const DRAIN_POLL_MS = 1_000;

/**
 * POSIX: the process group a detached service leads stands in for a job —
 * empty once no process of it is left (`kill(-pgid, 0)` answers ESRCH; EPERM
 * means one still runs), ended with SIGKILL to all of it. Nothing to let go
 * of. A group id is not reused while any member lives.
 */
export function processGroup(pgid: number): WindowsJob {
  return {
    empty: () => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ESRCH' ? true : code === 'EPERM' ? false : null;
      }
    },
    terminate: () => {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    },
    close: () => undefined,
  };
}

export class ServiceJobs {
  private readonly jobs = new WeakMap<object, WindowsJob>();
  /** What settles each service once it is gone: set when its root exits. */
  private readonly endings = new WeakMap<object, () => void>();
  /** The one drain wait of each child (see `holdUntilDrained`). */
  private readonly drains = new WeakMap<object, NodeJS.Timeout>();
  /** Children the session end already forced down: their stops only wait. */
  private readonly forced = new WeakSet<object>();

  /**
   * The factory, resolved BEFORE the spawn: koffi's first load must not
   * widen the window between the spawn and the job assignment.
   */
  factory(): JobFactory | null {
    return isWin ? windowsJobs() : processGroup;
  }

  /** Puts the just-spawned root `pid` of `child` in its own job. */
  attach(child: object, pid: number | undefined, make: JobFactory | null) {
    const job = pid && make ? make(pid) : null;
    if (job) this.jobs.set(child, job);
  }

  attachWhenKnown(
    child: object & { pid?: number | undefined },
    make: JobFactory | null,
  ) {
    if (isPtyChild(child) && !child.pid)
      return child.whenPid((pid) => this.attach(child, pid, make));
    this.attach(child, child.pid, make);
  }

  get(child: object): WindowsJob | null {
    return this.jobs.get(child) ?? null;
  }

  /** The service is gone: its handle is let go of (a no-op twice). */
  close(child: object): void {
    this.stopDrain(child);
    this.jobs.get(child)?.close();
  }

  /**
   * The session end: ends every job at once, marking every child forced;
   * answers the children that have no job (forced by their tree instead).
   */
  forceAll<T extends object>(children: readonly T[]): T[] {
    for (const child of children) {
      this.forced.add(child);
      this.jobs.get(child)?.terminate();
    }
    return children.filter((child) => !this.jobs.has(child));
  }

  /** What a stop of `child` works with: its job, and whether it was forced. */
  stopPlan(child: object): [job: WindowsJob | null, forced: boolean] {
    return [this.get(child), this.forced.has(child)];
  }

  /**
   * Its root exited during a stop: the stop's settlement runs `end` once
   * the job is empty. False for a child with no job: nothing to wait for.
   */
  holdEnding(child: object, end: () => void): boolean {
    if (!this.jobs.has(child)) return false;
    this.endings.set(child, end);
    return true;
  }

  /** The ending a root's exit left for the stop, taken once. */
  takeEnding(child: object): (() => void) | undefined {
    this.stopDrain(child);
    const end = this.endings.get(child);
    this.endings.delete(child);
    return end;
  }

  /**
   * Holds `end` for whichever settles `child` first: its job draining (a
   * slow poll, or at once when it has no job or cannot be read), or a later
   * stop that terminates the job and takes the ending. Stops waiting — and
   * lets go of the job — once the service no longer `owns` that child.
   */
  holdUntilDrained(child: object, end: () => void, owns: () => boolean): void {
    this.stopDrain(child); // one wait per child, however many stops failed
    this.endings.set(child, end);
    const job = this.jobs.get(child);
    const drained = (): void => this.takeEnding(child)?.();
    if (job?.empty() !== false) {
      drained();
      return;
    }
    const poll = setInterval(() => {
      if (owns() && job.empty() === false) return;
      this.stopDrain(child);
      if (owns()) drained();
      else job.close();
    }, DRAIN_POLL_MS);
    this.drains.set(child, poll);
  }

  private stopDrain(child: object): void {
    clearInterval(this.drains.get(child));
    this.drains.delete(child);
  }
}
