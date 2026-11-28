import type { ConfirmDecision } from './ipc-validators.js';

/**
 * «Instalar a las HH:MM», like Windows Update: the install modal's third
 * answer postpones a staged update to the time set in Ajustes. The schedule
 * is persisted (it survives a restart) and installs headlessly when its time
 * comes — unless that time went by while the machine slept or DevBar was
 * closed: then the normal modal asks, never a restart out of the blue.
 */

export interface ScheduledInstall {
  version: string;
  /** ISO instant the install is due. */
  at: string;
}

export interface InstallScheduleStore {
  getScheduledInstall: () => ScheduledInstall | null;
  saveScheduledInstall: (next: ScheduledInstall | null) => void;
  getGlobalSettings: () => { updateInstallTime: string };
}

export interface InstallScheduleDeps {
  store: InstallScheduleStore;
  /** The install modal, offering «Instalar a las `time`» as its third answer. */
  confirmInstall: (version: string, time: string) => Promise<ConfirmDecision>;
  /** The version staged on disk, or null while none is. */
  stagedVersion: () => string | null;
  /** The modal is open or an update step is running. */
  busy: () => boolean;
  /** Install the staged update with no modal (the user chose the time). */
  install: () => void;
  /** Ask with the normal install modal. */
  ask: () => void;
  /** The schedule changed: the windows repaint the update status. */
  changed: () => void;
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const DEFAULT_UPDATE_INSTALL_TIME = '22:00';

/** A due time this far behind the clock was missed (asleep, or closed). */
const MISSED_AFTER_MS = 5 * 60 * 1000;
/** How long a due install waits for an update step in flight to end. */
const BUSY_RETRY_MS = 60 * 1000;
/** setTimeout's ceiling; a later deadline is re-armed when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A 24-hour «HH:MM». */
export function isClockTime(value: unknown): value is string {
  return (
    typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)
  );
}

/** A stored schedule as read back, or null for anything else on disk. */
export function normalizeScheduledInstall(
  value: unknown,
): ScheduledInstall | null {
  if (value === null || typeof value !== 'object') return null;
  const { version, at } = value as Record<string, unknown>;
  if (typeof version !== 'string' || version === '') return null;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return null;
  return { version, at };
}

/** The next local `time` strictly after `now`: today, or else tomorrow. */
export function nextInstallAt(time: string, now: Date): Date {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

export function createInstallSchedule(deps: InstallScheduleDeps) {
  const now = deps.now ?? (() => new Date());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let timer: unknown = null;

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
    if (!next) disarm();
    deps.changed();
  };
  const missed = (scheduled: ScheduledInstall): boolean =>
    now().getTime() - Date.parse(scheduled.at) > MISSED_AFTER_MS;

  /** (Re)arm from the wall clock: after a resume, the old timer is stale. */
  function arm(): void {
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
    if (deps.busy()) return wait(BUSY_RETRY_MS);
    save(null);
    deps.install();
  }

  function schedule(version: string): ScheduledInstall {
    const time = deps.store.getGlobalSettings().updateInstallTime;
    const next = { version, at: nextInstallAt(time, now()).toISOString() };
    save(next);
    arm();
    return next;
  }

  return {
    schedule,
    arm,
    current: (): ScheduledInstall | null => deps.store.getScheduledInstall(),
    cancel: (): void => save(null),

    /** The modal's answer as «install now?»; a «later» schedules it. */
    async confirm(version: string): Promise<boolean> {
      const time = deps.store.getGlobalSettings().updateInstallTime;
      const decision = await deps.confirmInstall(version, time);
      if (decision === 'later') schedule(version);
      return decision === 'confirm';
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
