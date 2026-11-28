import fs from 'node:fs';
import path from 'node:path';
import type { ResumeWindow } from './domain-types.js';

/**
 * Session resume — remember what was running so a restart brings it back.
 *
 * DevBar owns its services' process trees: when it stops (reinstall via
 * `pnpm install-local`, in-place update, kill, crash), every service stops
 * with it. This module persists the running set to a small JSON file in the
 * app-data dir (which the bundle swap never touches) and lets the next
 * launch decide what to restart.
 *
 * The file is EPHEMERAL by design: it is written while the app lives
 * (debounced on every change to the running set, refreshed periodically so
 * a crash still leaves a fresh one), rewritten one last time on every
 * controlled exit with the exit reason, and CONSUMED — read and deleted —
 * by exactly one launch. Nothing lingers.
 *
 * This module is pure node (no electron) so it is fully unit-testable;
 * main.ts does the wiring (what counts as "running", which ids may be
 * resumed, where the app-data dir is).
 */

/** File name inside the app-data dir. */
export const RESUME_STATE_FILE = 'session-resume.json';

/**
 * A snapshot older than this is not resumed: it is too long after the
 * previous session for the services to be "the user's current state"
 * (e.g. the app crashed and came back the next morning).
 */
export const RESUME_WINDOW_MS = 10 * 60 * 1000;

/**
 * The window for an `update` exit: the swap or installer runs between the
 * quit and the relaunch, and the Windows installer bat alone may wait ~5 min
 * for DevBar to exit before the (slow, antivirus-scanned) setup even starts.
 */
export const RESUME_UPDATE_WINDOW_MS = 30 * 60 * 1000;

/** `10m`, the default, is RESUME_WINDOW_MS. */
export const DEFAULT_RESUME_WINDOW: ResumeWindow = '10m';

const RESUME_WINDOWS: Record<ResumeWindow, number | null> = {
  '10m': RESUME_WINDOW_MS,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  unlimited: null,
};

export function isResumeWindow(value: unknown): value is ResumeWindow {
  return typeof value === 'string' && Object.hasOwn(RESUME_WINDOWS, value);
}

/** The window in ms; null for no limit. An unknown value reads as 10 min. */
export function resumeWindowMs(value: ResumeWindow): number | null {
  return isResumeWindow(value) ? RESUME_WINDOWS[value] : RESUME_WINDOW_MS;
}

/** What else was running besides the services: re-run on resume. */
export interface ResumeExtras {
  /** Action process ids (`act:<group>:<action>`), re-run from scratch. */
  actions?: readonly string[];
  /** Workflow ids, re-run from their start. */
  workflows?: readonly string[];
}

/** Everything a session hands over: services, actions and workflow runs. */
export interface RunningSet {
  services: string[];
  actions: string[];
  workflows: string[];
  /** What the actions and workflows are called, for the install dialog's
   *  hint (never persisted). */
  labels?: string[];
}

/** What an id in the snapshot stands for, for the launch-time gate. */
export type ResumeKind = 'service' | 'action' | 'workflow';

/**
 * Why the snapshot was written.
 *  - `live`   — written while the app was running (change/refresh).
 *  - `kill`   — the last write on exit, after SIGINT/SIGTERM (install-local,
 *               `kill`, Ctrl+C).
 *  - `quit`   — the last write on exit, after a user-initiated quit.
 *  - `update` — the last write on exit, when the app is quitting to apply
 *               an update (swap script / installer).
 * Resume rule: `quit` never resumes (a deliberate stop stays a stop);
 * `live`/`kill`/`update` resume when fresh.
 */
export type ResumeExitReason = 'live' | 'kill' | 'quit' | 'update';

export interface ResumeSnapshot {
  /** Schema version (v1 had `services` only; it is still read). */
  v: 2;
  /** Epoch ms when the snapshot was taken. */
  at: number;
  /** Why the snapshot was written. */
  exit: ResumeExitReason;
  /** Process ids (`cmd:<group>:<command>`) that were running. */
  services: string[];
  actions: string[];
  workflows: string[];
}

/** Why a launch decided (or not) to resume. */
type ResumeReason =
  | 'fresh' // snapshot read, in window, resumable ids → resume
  | 'none' // no snapshot file
  | 'stale' // older than RESUME_WINDOW_MS
  | 'corrupt' // unreadable / wrong shape — deleted
  | 'user-quit' // previous session ended in a deliberate quit — deleted
  | 'empty'; // nothing left after filtering to valid ids — deleted
interface ResumeDecision {
  /** Service process ids to start (order preserved from the snapshot). */
  resume: string[];
  /** Action process ids to re-run. */
  actions: string[];
  /** Workflow ids to run again from their start. */
  workflows: string[];
  /** What the decision was and why — for logging. */
  reason: ResumeReason;
}

interface Clock {
  now(): number;
}
const realClock: Clock = { now: () => Date.now() };

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}
const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) =>
    clearInterval(handle as ReturnType<typeof setInterval>),
};

function snapshotFile(dir: string): string {
  return path.join(dir, RESUME_STATE_FILE);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const seen = new Set<string>();
  for (const id of a) {
    if (seen.has(id)) return false;
    seen.add(id);
  }
  for (const id of b) if (!seen.has(id)) return false;
  return true;
}

/**
 * Persist the running set. Atomic (tmp + rename) and best-effort: returns
 * false instead of throwing when the disk refuses, and never leaves the
 * tmp file behind when it does. An empty set DELETES the file — an app
 * with nothing running has nothing to hand over.
 */
export function saveSnapshot(
  dir: string,
  services: readonly string[],
  exit: ResumeExitReason,
  clock: Clock = realClock,
  extras: ResumeExtras = {},
): boolean {
  const actions = [...(extras.actions ?? [])];
  const workflows = [...(extras.workflows ?? [])];
  try {
    const file = snapshotFile(dir);
    if (services.length + actions.length + workflows.length === 0) {
      fs.rmSync(file, { force: true });
      return true;
    }
    fs.mkdirSync(dir, { recursive: true });
    const snap: ResumeSnapshot = {
      v: 2,
      at: clock.now(),
      exit,
      services: [...services],
      actions,
      workflows,
    };
    const tmp = `${file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(snap));
      fs.renameSync(tmp, file);
    } finally {
      // The atomicity is fine; the DEBRIS is what this cleans up. A
      // partial write (ENOSPC) or a failed rename (EXDEV, EPERM, a
      // Windows AV/indexer holding the destination open) would otherwise
      // strand one session-resume.json.tmp-<pid> per failing launch, for
      // ever. After a successful rename the tmp name is already gone, so
      // the happy path is untouched.
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Best effort: a tmp file we cannot remove must not turn a write
        // that actually landed into a reported failure.
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the snapshot, decide what to resume, and ALWAYS consume it (the file
 * is deleted in every branch — this launch is the only one that gets it).
 *
 * `isValid` is the launch-time gate (id still configured, still a command,
 * has a command, not confirm-gated). Non-string entries are dropped
 * silently; everything else that fails the gate becomes `empty` when
 * nothing is left.
 */
export function consumeSnapshot(
  dir: string,
  isValid: (id: string, kind: ResumeKind) => boolean,
  resumeWindow: ResumeWindow = DEFAULT_RESUME_WINDOW,
  clock: Clock = realClock,
): ResumeDecision {
  const file = snapshotFile(dir);
  const nothing = (reason: ResumeReason): ResumeDecision => ({
    resume: [],
    actions: [],
    workflows: [],
    reason,
  });
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return nothing('none');
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const snap = parsed as
      (Omit<Partial<ResumeSnapshot>, 'v'> & { v?: unknown }) | null;
    if (
      typeof snap !== 'object' ||
      snap === null ||
      // Full persisted contract: an unknown schema version or exit reason
      // means the snapshot was written by another (future?) version —
      // do not start services under unknown semantics.
      (snap.v !== 1 && snap.v !== 2) ||
      typeof snap.at !== 'number' ||
      !Number.isFinite(snap.at) ||
      (snap.exit !== 'live' &&
        snap.exit !== 'kill' &&
        snap.exit !== 'quit' &&
        snap.exit !== 'update') ||
      !Array.isArray(snap.services)
    ) {
      return nothing('corrupt');
    }
    // A clock rewind (at in the future) makes the age negative: treat it as
    // fresh rather than corrupt — the data itself is intact.
    // The user's window («Volver a iniciar lo que estaba en marcha»), and
    // for an update never less than its installer may take.
    const setting = resumeWindowMs(resumeWindow);
    const window =
      setting === null
        ? null
        : snap.exit === 'update'
          ? Math.max(setting, RESUME_UPDATE_WINDOW_MS)
          : setting;
    if (window !== null && clock.now() - snap.at > window)
      return nothing('stale');
    if (snap.exit === 'quit') return nothing('user-quit');
    // v1 has no actions/workflows; a non-array reads as none.
    const valid = (list: unknown, kind: ResumeKind): string[] =>
      Array.isArray(list)
        ? list.filter(
            (id): id is string => typeof id === 'string' && isValid(id, kind),
          )
        : [];
    const decision: ResumeDecision = {
      resume: valid(snap.services, 'service'),
      actions: valid(snap.actions, 'action'),
      workflows: valid(snap.workflows, 'workflow'),
      reason: 'fresh',
    };
    const count =
      decision.resume.length +
      decision.actions.length +
      decision.workflows.length;
    return count === 0 ? nothing('empty') : decision;
  } catch {
    return nothing('corrupt');
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Already gone — consuming twice must stay a no-op.
    }
  }
}

interface TrackerOptions {
  /** Debounce for change-driven writes. Default 750 ms. */
  writeDelayMs?: number;
  /** Periodic refresh while the set is non-empty (keeps a crash-resume
   * snapshot inside the window no matter when the set last changed).
   * Default 5 min. */
  refreshMs?: number;
  clock?: Clock;
  timers?: Timers;
}

/**
 * Live tracker: called with the current running set whenever it changes.
 *
 *  - writes are debounced (a service flapping must not hammer the disk);
 *  - a non-empty set is refreshed periodically so a CRASH (no exit handler)
 *    still leaves a snapshot inside the resume window;
 *  - `flush()` is the exit path: immediate write with the real exit reason,
 *    timers cancelled.
 */
export class SessionResumeTracker {
  private readonly dir: string;
  private readonly writeDelayMs: number;
  private readonly refreshMs: number;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private pending: string[] = [];
  private writeTimer: unknown = null;
  private refreshTimer: unknown = null;
  /**
   * What a session-end notice wrote: Windows may stop services before the
   * session really ends, and that shrink is not the user stopping them.
   */
  private noticed: string[] | null = null;

  constructor(dir: string, opts: TrackerOptions = {}) {
    this.dir = dir;
    this.writeDelayMs = opts.writeDelayMs ?? 750;
    this.refreshMs = opts.refreshMs ?? 5 * 60 * 1000;
    this.clock = opts.clock ?? realClock;
    this.timers = opts.timers ?? realTimers;
  }

  /**
   * Report the current running set. A no-op when the set is unchanged, so
   * log-driven state churn never re-arms the debounce. An EMPTY set is
   * written immediately (and deletes the snapshot file): left to the
   * debounce, a crash within that window would leave the previous
   * non-empty snapshot on disk and the next launch would restart
   * services the user already stopped.
   */
  track(ids: readonly string[]): void {
    const noticed = this.noticed;
    // After a session-end notice nothing shrinks or deletes the snapshot;
    // a service starting means the logoff was cancelled.
    if (noticed) {
      if (ids.every((id) => noticed.includes(id))) return;
      this.noticed = null;
    }
    if (sameSet(this.pending, ids)) return;
    if (this.writeTimer !== null) this.timers.clearTimeout(this.writeTimer);
    this.writeTimer = null;
    this.pending = [...ids];
    if (this.pending.length === 0) {
      this.stopRefresh();
      saveSnapshot(this.dir, this.pending, 'live', this.clock);
      return;
    }
    this.writeTimer = this.timers.setTimeout(() => {
      this.writeTimer = null;
      saveSnapshot(this.dir, this.pending, 'live', this.clock);
    }, this.writeDelayMs);
    this.syncRefresh();
  }

  /**
   * Immediate write on exit. `ids` is authoritative (the caller passes the
   * live running set; the tracker's own copy may be <1 debounce old).
   * Cancels every pending timer — the app is going.
   */
  flush(
    exit: ResumeExitReason,
    ids?: readonly string[],
    extras: ResumeExtras = {},
  ): boolean {
    // The session end that was noticed: a set that only shrank since then
    // lost its services to Windows, not to the user.
    const noticed = this.noticed;
    this.noticed = null;
    if (noticed && ids?.every((id) => noticed.includes(id))) ids = noticed;
    if (this.writeTimer !== null) {
      this.timers.clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (ids !== undefined) this.pending = [...ids];
    this.stopRefresh();
    return saveSnapshot(this.dir, this.pending, exit, this.clock, extras);
  }

  /**
   * A session end was announced: write `ids` now with `exit`, and keep
   * tracking — the pending write and the refresh stay (a session end
   * announced but then cancelled must not turn the crash snapshot off).
   * Until it ends or a service starts, `track` keeps the set from shrinking.
   */
  snapshot(
    exit: ResumeExitReason,
    ids: readonly string[],
    extras: ResumeExtras = {},
  ): boolean {
    this.noticed = [...ids];
    return saveSnapshot(this.dir, ids, exit, this.clock, extras);
  }

  /** Drop everything without writing (never reached in normal exits). */
  dispose(): void {
    if (this.writeTimer !== null) {
      this.timers.clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.stopRefresh();
  }

  private syncRefresh(): void {
    if (this.pending.length > 0 && this.refreshTimer === null) {
      this.refreshTimer = this.timers.setInterval(
        () => saveSnapshot(this.dir, this.pending, 'live', this.clock),
        this.refreshMs,
      );
    }
    if (this.pending.length === 0 && this.refreshTimer !== null)
      this.stopRefresh();
  }

  private stopRefresh(): void {
    if (this.refreshTimer !== null) {
      this.timers.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }
}

/** What the gate needs to know about the ids it is asked about. */
export interface ResumeLookups {
  resolveTarget: (id: string) => {
    kind: string;
    target: {
      name?: string | undefined;
      command?: string | undefined;
      confirm?: boolean | undefined;
    };
  } | null;
  workflow: (id: string) => {
    name: string;
    trigger: { kind: string; confirm?: boolean | undefined };
  } | null;
}

/**
 * Whether `id` may be restarted unattended: still configured, still of its
 * kind, with something to run, and never behind a confirmation (a confirm-
 * gated command or action, a manual workflow that asks first). The one
 * predicate the relaunch and the install dialog's hint share.
 */
export function resumeGate({ resolveTarget, workflow }: ResumeLookups) {
  return (id: string, kind: ResumeKind): boolean => {
    if (kind === 'workflow') {
      const trigger = workflow(id)?.trigger;
      return (
        trigger !== undefined && !(trigger.kind === 'manual' && trigger.confirm)
      );
    }
    const resolved = resolveTarget(id);
    const expected = kind === 'service' ? 'command' : 'action';
    if (!resolved || resolved.kind !== expected) return false;
    if (!resolved.target.command?.trim()) return false;
    return !resolved.target.confirm;
  };
}

/**
 * What runs right now and a relaunch would bring back, as a session hands
 * it over: the services, the actions in flight and the workflow runs, each
 * through `resumeGate`. Workflows run pre-scripts, never actions, so an
 * action here was started on its own and re-runs on its own.
 */
export function runningSet(
  processManager: {
    runningCommandIds: () => string[];
    runningActionIds: () => string[];
    resolveTarget: ResumeLookups['resolveTarget'];
  },
  workflowRunner: {
    runStates: () => ReadonlyArray<{ workflowId: string; status: string }>;
    workflow: ResumeLookups['workflow'];
  },
): RunningSet {
  const gate = resumeGate({
    resolveTarget: (id) => processManager.resolveTarget(id),
    workflow: (id) => workflowRunner.workflow(id),
  });
  const services = processManager
    .runningCommandIds()
    .filter((id) => gate(id, 'service'));
  const actions = processManager
    .runningActionIds()
    .filter((id) => gate(id, 'action'));
  const workflows = workflowRunner
    .runStates()
    .filter((run) => run.status === 'running')
    .map((run) => run.workflowId)
    .filter((id) => gate(id, 'workflow'));
  const labels = [
    ...actions.map((id) => processManager.resolveTarget(id)?.target.name),
    ...workflows.map((id) => workflowRunner.workflow(id)?.name),
  ].filter((name): name is string => typeof name === 'string' && name !== '');
  return { services, actions, workflows, labels };
}
