import type { ConfirmAnswer } from './confirm-queue.js';

/**
 * «Posponer…», like Windows Update: the install modal's third answer
 * postpones a staged update to a time the user picks there. The schedule
 * is persisted (it survives a restart) and installs headlessly when its time
 * comes — unless that time went by while the machine slept or DevBar was
 * closed, however briefly: then the normal modal asks, never a restart out
 * of the blue. Only a timer's own few seconds of lateness count as on time.
 */

export interface ScheduledInstall {
  version: string;
  /** ISO instant the install is due. */
  at: string;
  /** Bring back what runs at that moment (the dialog's checkbox). */
  resume: boolean;
}

export interface InstallScheduleStore {
  getScheduledInstall: () => ScheduledInstall | null;
  saveScheduledInstall: (next: ScheduledInstall | null) => void;
}

export interface InstallScheduleDeps {
  store: InstallScheduleStore;
  /** The install modal; «Posponer…» answers `later` with the chosen time. */
  confirmInstall: (version: string) => Promise<ConfirmAnswer>;
  /** The version staged on disk, or null while none is. */
  stagedVersion: () => string | null;
  /** The modal is open or an update step is running. */
  busy: () => boolean;
  /** Install the staged update with no modal (the user chose the time). */
  install: (resume: boolean) => void;
  /** Ask with the normal install modal. */
  ask: () => void;
  /** The schedule changed: the windows repaint the update status. */
  changed: () => void;
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** A timer's own lateness; any later than this, the time was missed. */
const TIMER_JITTER_MS = 30 * 1000;
/** How long a due install waits for an update step in flight to end. */
const BUSY_RETRY_MS = 60 * 1000;
/** setTimeout's ceiling; a later deadline is re-armed when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A stored schedule as read back, or null for anything else on disk. */
export function normalizeScheduledInstall(
  value: unknown,
): ScheduledInstall | null {
  if (value === null || typeof value !== 'object') return null;
  const { version, at } = value as Record<string, unknown>;
  if (typeof version !== 'string' || version === '') return null;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return null;
  // Absent in a record written before the checkbox existed: bring back.
  const { resume } = value as Record<string, unknown>;
  return { version, at, resume: resume !== false };
}

export function createInstallSchedule(deps: InstallScheduleDeps) {
  const now = deps.now ?? (() => new Date());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  /** The due time was met: waiting out a busy step does not miss it. */
  let metOnTime = false;
  /** The app is quitting: nothing arms again. */
  let stopped = false;

  const disarm = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const wait = (ms: number): void => {
    disarm();
    timer = setTimer(due, Math.min(Math.max(0, ms), MAX_TIMER_MS));
  };
  const save = (next: ScheduledInstall | null): void => {
    deps.store.saveScheduledInstall(next);
    metOnTime = false;
    if (!next) disarm();
    deps.changed();
  };
  const missed = (scheduled: ScheduledInstall): boolean =>
    !metOnTime && now().getTime() - Date.parse(scheduled.at) > TIMER_JITTER_MS;

  /** (Re)arm from the wall clock: after a resume, the old timer is stale. */
  function arm(): void {
    if (stopped) return;
    const scheduled = deps.store.getScheduledInstall();
    if (scheduled) wait(Date.parse(scheduled.at) - now().getTime());
    else disarm();
  }

  function due(): void {
    timer = null;
    const scheduled = deps.store.getScheduledInstall();
    if (!scheduled) return;
    if (Date.parse(scheduled.at) > now().getTime()) return arm();
    const staged = deps.stagedVersion();
    // Not on disk yet (a launch still downloading it): its staging decides.
    if (staged === null) return;
    // A newer version superseded it; its own staging asks about it.
    if (staged !== scheduled.version) return save(null);
    if (missed(scheduled)) {
      save(null);
      deps.ask();
      return;
    }
    if (deps.busy()) {
      metOnTime = true;
      return wait(BUSY_RETRY_MS);
    }
    save(null);
    deps.install(scheduled.resume);
  }

  function schedule(
    version: string,
    at: number,
    resume = true,
  ): ScheduledInstall {
    const next = { version, at: new Date(at).toISOString(), resume };
    save(next);
    arm();
    return next;
  }

  return {
    schedule,
    arm,
    current: (): ScheduledInstall | null => deps.store.getScheduledInstall(),
    cancel: (): void => save(null),
    /** The app quits: drop the timer, keep the record for the next launch. */
    stop: (): void => {
      stopped = true;
      disarm();
    },

    /**
     * The modal's answer as «install now?»: with whether to bring back what
     * runs, or null for no. A «later» schedules it instead.
     */
    async confirm(version: string): Promise<{ resume: boolean } | null> {
      const answer = await deps.confirmInstall(version);
      if (answer.decision === 'later')
        schedule(version, answer.at, answer.resume);
      return answer.decision === 'confirm' ? { resume: answer.resume } : null;
    },

    /**
     * A version was just staged: true when its schedule still lies ahead (it
     * then waits for it, unasked). Any other schedule goes: a newer version
     * supersedes it, and one whose time passed is asked about instead.
     */
    holds(version: string): boolean {
      const scheduled = deps.store.getScheduledInstall();
      if (!scheduled) return false;
      if (scheduled.version !== version || missed(scheduled)) {
        save(null);
        return false;
      }
      arm();
      return true;
    },
  };
}
