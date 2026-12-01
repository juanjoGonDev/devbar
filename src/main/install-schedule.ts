import type { ConfirmAnswer } from './confirm-queue.js';

/**
 * «Posponer…», like Windows Update: the install modal's third answer
 * postpones a staged update to a time the user picks there. The schedule
 * is persisted (it survives a restart) and installs headlessly when its time
 * comes — unless that time went by while the machine slept or DevBar was
 * closed, however briefly: then the normal modal asks, never a restart out
 * of the blue. Only the timer armed for that time may be a few seconds late
 * (its own jitter); a wake or a launch after the time always asks.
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
  /** Where the schedule is kept (the config store). */
  installSchedule: InstallScheduleStore;
  /** The install modal; «Posponer…» answers `later` with the chosen time. */
  confirmInstall: (version: string) => Promise<ConfirmAnswer>;
  /** The version staged on disk, or null while none is. */
  stagedVersion: () => string | null;
  /** The modal is open or an update step is running. */
  busy: () => boolean;
  /** The staged copy is the release and can be swapped in right now. */
  installable: () => boolean;
  /** Install the staged update with no modal (the user chose the time). */
  install: (
    resume: boolean,
  ) => Promise<{ ok: boolean; error?: string | undefined }>;
  /** Ask with the normal install modal. */
  ask: () => void;
  /**
   * The config window is open: its unsaved edits would be lost to an
   * unasked restart, so a due install asks first, letting them be saved.
   */
  configOpen: () => boolean;
  /** The schedule changed: the windows repaint the update status. */
  changed: () => void;
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** The armed timer's own lateness; any later than this, the time was missed. */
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
  /** The time was missed, and the prompt about it waits for a busy step. */
  let missedPending = false;

  const disarm = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  /**
   * The machine went to sleep while the armed timer waited: caught even
   * when the wake notice comes after that timer fired within its jitter.
   */
  let sleptSinceArmed = false;
  const wait = (ms: number): void => {
    disarm();
    sleptSinceArmed = false;
    timer = setTimer(due, Math.min(Math.max(0, ms), MAX_TIMER_MS));
  };
  const save = (next: ScheduledInstall | null): void => {
    deps.installSchedule.saveScheduledInstall(next);
    metOnTime = false;
    missedPending = false;
    if (!next) disarm();
    deps.changed();
  };
  /** When the busy retry is due, wall clock: it may fire late after sleep. */
  let retryDueAt = 0;
  /**
   * Only for the callback of the timer armed for this deadline (or for its
   * busy retry): later than that timer's own jitter, the time went by
   * unattended — asleep, typically.
   */
  const missed = (scheduled: ScheduledInstall): boolean =>
    now().getTime() - (metOnTime ? retryDueAt : Date.parse(scheduled.at)) >
    TIMER_JITTER_MS;
  /** For a wake or a launch: any time past the deadline went by unattended. */
  const overdue = (scheduled: ScheduledInstall): boolean =>
    now().getTime() > Date.parse(scheduled.at);

  /** Arm the timer for the stored deadline, from the wall clock. */
  function arm(): void {
    if (stopped) return;
    const scheduled = deps.installSchedule.getScheduledInstall();
    if (scheduled) wait(Date.parse(scheduled.at) - now().getTime());
    else disarm();
  }

  function due(): void {
    timer = null;
    const scheduled = deps.installSchedule.getScheduledInstall();
    if (!scheduled) return;
    if (Date.parse(scheduled.at) > now().getTime()) return arm();
    const staged = deps.stagedVersion();
    // Not on disk yet (a launch still downloading it): its staging decides.
    if (staged === null) return;
    // A newer version superseded it; its own staging asks about it.
    if (staged !== scheduled.version) return save(null);
    if (
      missedPending ||
      missed(scheduled) ||
      sleptSinceArmed ||
      deps.configOpen()
    )
      return askMissed();
    if (deps.busy()) {
      metOnTime = true;
      retryDueAt = now().getTime() + BUSY_RETRY_MS;
      return wait(BUSY_RETRY_MS);
    }
    if (!installable(scheduled)) return;
    save(null);
    void deps.install(scheduled.resume).then((res) => {
      if (res.ok) return;
      console.error(
        `[updates] la instalación programada falló: ${res.error ?? 'desconocido'}`,
      );
      deps.ask(); // the modal says what failed, and offers to retry
    });
  }

  /**
   * Whether the staged copy can actually be installed now (it is still the
   * release, and fits the install folder). If not, the schedule is dropped:
   * asking would start an assisted download of something else instead.
   */
  function installable(scheduled: ScheduledInstall): boolean {
    if (deps.installable()) return true;
    console.warn(
      `[updates] v${scheduled.version} programada ya no se puede instalar`,
    );
    save(null);
    return false;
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

  /**
   * The machine woke up: the old timer slept with it, so it is recomputed —
   * unless the deadline went by meanwhile, which is asked about, never
   * installed (whatever a busy retry had recorded before the sleep).
   */
  function wake(): void {
    if (stopped) return;
    metOnTime = false;
    const scheduled = deps.installSchedule.getScheduledInstall();
    if (!scheduled || !overdue(scheduled)) return arm();
    disarm();
    const staged = deps.stagedVersion();
    // Not on disk yet: its staging asks (`holds` sees the time passed).
    if (staged === null) return;
    if (staged !== scheduled.version) return save(null);
    askMissed();
  }

  /**
   * Ask about a missed time with the normal modal. The schedule stays until
   * the modal is answered (`confirm`): one that could not show (an update
   * step busy) or only stepped aside for a script's confirmation is asked
   * again by the busy retry.
   */
  function askMissed(): void {
    missedPending = true;
    if (deps.busy()) return wait(BUSY_RETRY_MS);
    const scheduled = deps.installSchedule.getScheduledInstall();
    if (scheduled && !installable(scheduled)) return;
    wait(BUSY_RETRY_MS);
    deps.ask();
  }

  return {
    schedule,
    /** Follow the machine's sleep and wake (Electron's powerMonitor). */
    follow(power: {
      on(event: 'suspend' | 'resume', listener: () => void): unknown;
    }): void {
      power.on('suspend', () => {
        sleptSinceArmed = true;
      });
      power.on('resume', wake);
    },
    current: (): ScheduledInstall | null =>
      deps.installSchedule.getScheduledInstall(),
    cancel: (): void => save(null),
    /** An install started: the schedule is done with, then `exit` runs. */
    forgetOn<T>(exit: (value: T) => void, value: T): void {
      save(null);
      exit(value);
    },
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
      // The quit closed the modal: nobody answered, and the schedule waits
      // for the next launch untouched.
      if (stopped) return null;
      if (answer.decision === 'later')
        schedule(version, answer.at, answer.resume);
      // «Ahora no» to the very install a due schedule was waiting to run (or
      // to ask about): declined, so it neither installs nor asks again.
      const waiting = metOnTime || missedPending;
      // A modal that only stepped aside (for a script's confirmation) was
      // answered by nobody: the busy retry keeps its turn, and asks again.
      // Answered «Reiniciar e instalar» too: the install goes ahead now, and
      // one that fails says so in its own modal, never in a minute's retry.
      if (
        waiting &&
        (answer.decision === 'confirm' ||
          (answer.decision === 'cancel' && !answer.yielded))
      )
        save(null);
      else if (answer.decision === 'cancel' && missedPending)
        wait(BUSY_RETRY_MS);
      return answer.decision === 'confirm' ? { resume: answer.resume } : null;
    },

    /**
     * A version was just staged: true when its schedule still lies ahead (it
     * then waits for it, unasked). Any other schedule goes: a newer version
     * supersedes it, and one whose time passed is asked about instead.
     */
    holds(version: string): boolean {
      const scheduled = deps.installSchedule.getScheduledInstall();
      if (!scheduled) return false;
      if (scheduled.version !== version || overdue(scheduled)) {
        save(null);
        return false;
      }
      arm();
      return true;
    },
  };
}
