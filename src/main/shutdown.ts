import type {
  ResumeExitReason,
  ResumeExtras,
  RunningSet,
} from '../session-resume.js';
import { errorMessage } from './ipc-validators.js';

/**
 * Never orphan a service. A service that outlives DevBar keeps its port and
 * breaks the next start ("address already in use"), so EVERY exit path funnels
 * into one cleanup:
 *
 *   * `before-quit` — tray "Salir", `app:quit`, the update swap. Electron does
 *     not await an async before-quit handler: signalling only the first service
 *     and letting the event loop move on to will-quit orphans the rest.
 *     `preventDefault` + cleanup + `app.quit()` is the supported "quit when
 *     ready" pattern.
 *   * SIGINT / SIGTERM — Ctrl+C in the `pnpm start` terminal, or `kill <pid>`.
 *     Node's default is to exit instantly, leaving every service tree alive.
 *   * OS shutdown / logoff — `powerMonitor` 'shutdown' (Linux) and a
 *     window's 'query-session-end' / 'session-end' (Windows). macOS has no
 *     such event of its own: a logout or shutdown quits DevBar like «Salir»
 *     (a deliberate stop, nothing resumes).
 *
 * A hard kill (SIGKILL, `taskkill` without /T) runs none of this, so its
 * services can outlive DevBar. A Windows session end force-stops the
 * services (no graceful stop), and is best effort too: the forced stop is
 * synchronous only within its budget, and Windows may end the process
 * before every service tree is gone.
 */

type ShutdownPhase = 'idle' | 'cleaning' | 'done';

export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`cleanup still not done after ${ms} ms`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

interface ResumeTrackerLike {
  flush: (
    exit: ResumeExitReason,
    ids?: readonly string[],
    extras?: ResumeExtras,
  ) => boolean;
  /** Writes now without ending the tracking. */
  snapshot: (
    exit: ResumeExitReason,
    ids: readonly string[],
    extras?: ResumeExtras,
  ) => boolean;
}

export interface ShutdownDeps {
  isPrimary: boolean;
  smokeMode: boolean;
  repoWatcher: { closeAll(): void };
  /**
   * «Control remoto» and MCP: stop listening before anything else goes. It
   * settles once the MCP half removed what assistants made temporary until
   * DevBar closes.
   */
  remoteServer: { close(): Promise<void> };
  workflowRunner: {
    anyRunning(): boolean;
    cancelAll(): unknown;
    /** The cleanup began: run() refuses from now on. */
    shutdown(): void;
  };
  processManager: {
    /** The cleanup began: start() refuses from now on. */
    shutdown(): void;
    stopAll(): Promise<{ ok: boolean; failed: string[] }>;
    /** Everything still running, whether it may be resumed or not. */
    runningIds(): string[];
    /** Whether `id` ends with DevBar anyway (a Windows service's job). */
    endsWithDevBar(id: string): boolean;
    /** Last resort, no grace: the process is about to be terminated. */
    forceKillAll(): void;
  };
  /** Read late: the tracker only exists once the app-data dir is known. */
  sessionResume: () => ResumeTrackerLike | null;
  /** What runs now: services, actions and workflow runs. */
  runningSet: () => RunningSet;
  /** Drop the config window's unsaved-changes veto before the windows go. */
  releaseConfigCloseGuard: () => void;
  /** No update check or download may start or keep running past the quit. */
  stopUpdates: () => void;
  /** Nor a report gh is still creating (it ends, its temp dir goes). */
  abortReport: () => void;
  /** Nor a schedule: it would start what the cleanup is stopping. */
  stopSchedules: () => void;
  appQuit: () => void;
  /** `process.exit` unless a test swaps it. */
  processExit?: (code: number) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  now?: () => number;
  stopAllDeadlineMs?: number;
  /** How long the quit waits for `remoteServer.close()`. */
  closeDeadlineMs?: number;
  forceExitDelayMs?: number;
}

export interface ShutdownController {
  phase: () => ShutdownPhase;
  /**
   * Runs `track` (the resume tracker's write) when it may: never during a
   * shutdown, nor while a logoff notice from the last minute stands — what
   * it saved must not shrink as Windows stops services. A logoff that was
   * cancelled after all is tracked again once that minute is over.
   */
  whenTracking: (track: () => void) => void;
  /**
   * Record this exit as an UPDATE. `resume`: whether the relaunch brings
   * back what was running (the install dialog's checkbox; headless installs
   * pass true).
   */
  markUpdateExit: (resume: boolean) => void;
  cleanup: () => Promise<void>;
  onBeforeQuit: (event: { preventDefault(): void }) => void;
  onTerminalSignal: () => void;
  /**
   * The OS is shutting down or logging off: stop the services, then quit.
   * `final` is Windows' 'session-end', after which Electron terminates the
   * process: the graceful stop cannot be awaited there.
   */
  onSessionEnd: (final?: boolean) => void;
  /**
   * Windows' 'query-session-end': the session may end — or the user may
   * still cancel it. Only the resume snapshot is written (services back at
   * the next launch); nothing stops until 'session-end'.
   */
  onSessionEndNotice: () => void;
}

/** How long after 'query-session-end' its 'session-end' may come. */
const NOTICE_TTL_MS = 60_000;

export function createShutdownController(
  deps: ShutdownDeps,
): ShutdownController {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  /** Windows' 'session-end' reaches every window: handled once. */
  let sessionEnded = false;
  // Above a Windows stop's worst case (Ctrl+C helper 4 s, then grace and
  // give-up 6.5 s: see src/process/spawn.ts). The Windows installer .bat
  // waits up to ~300 s for DevBar's pid, so a longer quit never races it.
  const stopAllDeadlineMs = deps.stopAllDeadlineMs ?? 12_000;
  // Removing a temporary command waits for it to stop: a few seconds at most,
  // and what is still there at the deadline goes at the next start.
  const closeDeadlineMs = deps.closeDeadlineMs ?? 5000;
  const forceExitDelayMs = deps.forceExitDelayMs ?? 4000;
  const now = deps.now ?? Date.now;
  const processExit =
    deps.processExit ?? ((code: number) => process.exit(code));

  let phase: ShutdownPhase = 'idle';
  // The in-flight cleanup, shared by every caller that arrives while it is
  // running: resolving them immediately would let that caller quit the process
  // the moment ITS (instant) promise settles — mid-stopAll.
  let activeCleanup: Promise<void> | null = null;
  let quitFollowUpScheduled = false;
  let terminalSignals = 0;
  /** `quit` is the default; the signal handler rewrites it to `kill` and the
   *  update flows to `update`. A `quit` snapshot is never resumed — a
   *  deliberate stop stays a stop. */
  let pendingExitReason: ResumeExitReason = 'quit';
  /** The install dialog's «Volver a iniciar…»: unchecked, nothing resumes. */
  let resumeAfterUpdate = true;
  /**
   * What ran at Windows' 'query-session-end': services Windows stops before
   * 'session-end' arrives still come back. Only that end reads it.
   */
  let noticed: { services: readonly string[]; at: number } | null = null;
  /** The one-shot re-track a pending notice armed. */
  let retrack: unknown = null;
  /** A logoff was announced moments ago, and may still go ahead. */
  const noticePending = (): boolean =>
    noticed !== null && now() - noticed.at <= NOTICE_TTL_MS;

  /**
   * What the next launch gets back: nothing after an update that said no,
   * and only the services after any other exit — re-running actions and
   * workflows is what an update's «Volver a iniciar…» offers, nothing else.
   */
  const resumableSet = (): RunningSet => {
    if (pendingExitReason === 'update')
      return resumeAfterUpdate
        ? deps.runningSet()
        : { services: [], actions: [], workflows: [] };
    const services = deps.runningSet().services;
    // A notice long gone was a logoff the user cancelled: not this end's.
    const recent =
      sessionEnded && noticePending() ? (noticed?.services ?? []) : [];
    return {
      services: [...new Set([...recent, ...services])],
      actions: [],
      workflows: [],
    };
  };

  /** Written with the exit reason that decides whether the next launch may
   *  resume it. */
  const flushResume = (
    tracker: ResumeTrackerLike,
    running: RunningSet,
    reason: ResumeExitReason,
  ) =>
    tracker.flush(reason, running.services, {
      actions: running.actions,
      workflows: running.workflows,
    });

  async function performShutdownCleanup(): Promise<void> {
    try {
      // One reason for every write of this cleanup, whatever arrives later.
      const reason = pendingExitReason;
      // Nothing new starts behind the stopAll below.
      deps.processManager.shutdown();
      deps.workflowRunner.shutdown();
      deps.stopSchedules();
      deps.releaseConfigCloseGuard();
      try {
        deps.stopUpdates();
      } catch (err) {
        console.error(`shutdown: could not stop updates: ${errorMessage(err)}`);
      }
      deps.abortReport();
      deps.repoWatcher.closeAll();
      // Settles once MCP removed what went with DevBar: awaited below.
      const closing = deps.remoteServer.close();
      // Session resume: capture what runs BEFORE anything is cancelled or
      // stopped (afterwards there is nothing left to hand over). Smoke mode
      // runs on CI hosts without user services — skip it.
      const tracker = deps.smokeMode ? null : deps.sessionResume();
      const running = tracker ? resumableSet() : null;
      // Cancel every workflow run still in flight.
      if (deps.workflowRunner.anyRunning()) {
        try {
          deps.workflowRunner.cancelAll();
        } catch (_) {}
      }
      if (tracker && running) flushResume(tracker, running, reason);
      // A temporary service MCP removes is stopped by its removal, before
      // the rest stop (the next launch never resumes one that is gone).
      // Bounded: what is still there at the deadline goes at the next start.
      await withDeadline(closing, closeDeadlineMs).catch((err: unknown) =>
        console.error(`shutdown: closing MCP: ${errorMessage(err)}`),
      );
      // Every running service — commands, actions AND pre-scripts: stopAll
      // walks the manager's own state, not just the configured commands. Each
      // stop escalates to SIGKILL / taskkill /F after 5 s; the overall deadline
      // keeps one wedged service from holding the quit hostage.
      const stopped = await withDeadline(
        deps.processManager.stopAll(),
        stopAllDeadlineMs,
      ).catch((err: unknown) => {
        // The deadline went by: whatever still runs is a survivor.
        console.error(`shutdown cleanup: ${errorMessage(err)}`);
        return { ok: false, failed: deps.processManager.runningIds() };
      });
      if (!stopped.ok) {
        // Best effort: the quit still proceeds, but log WHAT survived — a
        // wedged child left running after quit is an "address in use" bomb.
        console.error(
          `shutdown cleanup: ${stopped.failed.length} service(s) still running after forced stop: ${stopped.failed.join(', ')}`,
        );
        // A service that survived the quit is STILL RUNNING: resuming it on the
        // next launch would start a second copy (port conflicts, duplicate
        // work). Rewrite the snapshot without it — successfully stopped
        // commands keep their resume entries, and so does a Windows service
        // in its job: it ends with DevBar anyway.
        if (running && tracker) {
          const survivors = new Set(
            stopped.failed.filter(
              (id) => !deps.processManager.endsWithDevBar(id),
            ),
          );
          const gone = (id: string): boolean => !survivors.has(id);
          tracker.flush(reason, running.services.filter(gone), {
            actions: running.actions.filter(gone),
            workflows: running.workflows,
          });
        }
      }
    } catch (err) {
      // Cleanup is best-effort; the quit itself must always proceed.
      console.error(`shutdown cleanup failed: ${errorMessage(err)}`);
    } finally {
      phase = 'done';
    }
  }

  async function cleanup(): Promise<void> {
    if (phase === 'done') return;
    if (phase === 'cleaning' && activeCleanup) return activeCleanup;
    phase = 'cleaning';
    const run = performShutdownCleanup();
    activeCleanup = run;
    try {
      await run;
    } finally {
      if (activeCleanup === run) activeCleanup = null;
    }
  }

  // Exactly one follow-up quit per cleanup. Re-queueing on every prevented
  // before-quit would spin a microtask storm (each app.quit() re-fires
  // before-quit while the cleanup is still running) and starve the very
  // cleanup it is supposed to wait for.
  function scheduleQuitAfterCleanup(): void {
    if (quitFollowUpScheduled) return;
    quitFollowUpScheduled = true;
    void cleanup().then(() => {
      quitFollowUpScheduled = false;
      deps.appQuit();
    });
  }

  const controller: ShutdownController = {
    phase: () => phase,
    whenTracking(track): void {
      if (phase !== 'idle') return;
      if (!noticePending()) return track();
      if (retrack !== null) return;
      retrack = setTimer(
        () => {
          retrack = null;
          controller.whenTracking(track);
        },
        (noticed?.at ?? now()) + NOTICE_TTL_MS + 1 - now(),
      );
    },
    markUpdateExit: (resume) => {
      pendingExitReason = 'update';
      resumeAfterUpdate = resume;
    },
    cleanup,

    onBeforeQuit(event): void {
      // A second instance quit must be INSTANT: it runs no services and must
      // not touch the primary's session-resume snapshot (an empty flush would
      // delete it).
      if (!deps.isPrimary) return;
      if (phase === 'done') return; // cleanup finished — let it die
      event.preventDefault(); // still cleaning (or not started) — hold the quit
      scheduleQuitAfterCleanup();
    },

    onSessionEnd(final = false): void {
      // Windows sends it to every window: the shared follow-up makes all of
      // them one cleanup and one quit.
      if (!deps.isPrimary) {
        deps.appQuit();
        return;
      }
      // A shutdown, reboot or logoff is not a deliberate «stop everything»:
      // the services come back on Windows and Linux (macOS never gets here:
      // see routeExits, it quits like «Salir») — if DevBar is launched again
      // within the resume window the user set (Ajustes › General › Inicio,
      // 10 minutes by default); later, they stay stopped.
      // Only before a cleanup began, and never over an update's reason.
      if (phase === 'idle' && pendingExitReason !== 'update')
        pendingExitReason = 'kill';
      if (!final) {
        scheduleQuitAfterCleanup();
        return;
      }
      if (sessionEnded) return;
      sessionEnded = true;
      // Windows ends the process once 'session-end' returns, so nothing
      // awaited is guaranteed to run. The snapshot is written first (all
      // that may outlive the end), then every tree is FORCE-stopped
      // synchronously within a few seconds — a soft stop could not run
      // meanwhile, so a Windows logoff or shutdown is not graceful (a quit
      // or an update is) — and only then the cleanup starts: its stops of
      // what was forced send nothing (no Ctrl+C helper, no taskkill) and
      // only wait for it to be gone. Best effort: Windows may end DevBar
      // before every tree is gone.
      const tracker = deps.smokeMode ? null : deps.sessionResume();
      if (phase === 'idle' && tracker)
        flushResume(tracker, resumableSet(), pendingExitReason);
      if (phase !== 'done') deps.processManager.forceKillAll();
      scheduleQuitAfterCleanup();
    },

    onSessionEndNotice(): void {
      if (!deps.isPrimary || phase !== 'idle') return;
      // An update on its way writes its own snapshot.
      if (pendingExitReason === 'update') return;
      const tracker = deps.smokeMode ? null : deps.sessionResume();
      // Every window hears the notice: a later one adds to what the first
      // saw (Windows may have stopped services in between), never drops it.
      const before = noticePending() ? (noticed?.services ?? []) : [];
      const services = [...new Set([...before, ...deps.runningSet().services])];
      noticed = { services, at: now() };
      // Tracking goes on: the user may still cancel the logoff.
      tracker?.snapshot('kill', noticed.services, {
        actions: [],
        workflows: [],
      });
    },

    onTerminalSignal(): void {
      terminalSignals += 1;
      if (!deps.isPrimary) {
        processExit(0);
        return;
      }
      // install-local / `kill` / Ctrl+C: the next launch may resume the
      // services (reason recorded when the snapshot is flushed on cleanup)
      // — unless a cleanup already runs, or an update is the reason.
      if (phase === 'idle' && pendingExitReason !== 'update')
        pendingExitReason = 'kill';
      if (terminalSignals > 1) {
        // Second Ctrl+C / kill: the user wants out NOW.
        processExit(0);
        return;
      }
      if (phase === 'idle') {
        void cleanup().then(() => {
          // app.quit (not app.exit): a bare exit skips Electron's own shutdown
          // sequence, which is what tears down its child processes (GPU /
          // renderer / utility helpers). A helper that outlives the main
          // process still holds the inherited single-instance socket, and the
          // next launch then dies as a silent second instance. The safety net
          // covers a quit that gets stuck.
          deps.appQuit();
          setTimer(() => processExit(0), forceExitDelayMs);
        });
      } else if (phase === 'done') {
        processExit(0); // already clean
      }
      // 'cleaning': a cleanup is already running and will terminate the
      // process (the before-quit follow-up or the first signal's exit).
    },
  };
  return controller;
}

interface SessionWindow {
  on(event: 'query-session-end', listener: () => void): unknown;
  on(event: 'session-end', listener: () => void): unknown;
}

/** The Electron and Node emitters every exit arrives through. */
export interface ExitEmitters {
  app: {
    on(
      event: 'before-quit',
      listener: (event: { preventDefault(): void }) => void,
    ): unknown;
    on(
      event: 'browser-window-created',
      listener: (event: unknown, win: SessionWindow) => void,
    ): unknown;
    whenReady(): Promise<unknown>;
  };
  process: {
    on(event: NodeJS.Signals, listener: () => void): unknown;
    platform: NodeJS.Platform;
  };
  /** Usable only once the app is ready. */
  powerMonitor: {
    on(
      event: 'shutdown',
      listener: (event?: { preventDefault?: () => void }) => void,
    ): unknown;
  };
}

/**
 * Route every way out into the controller. OS shutdown / logoff too: Linux
 * announces it through powerMonitor (preventDefault asks the system to wait
 * for the cleanup); Windows tells every window, with no way to hold the
 * session end (Electron has no ShutdownBlockReason), so the cleanup just
 * starts as early as it can. Not on macOS: there Electron emits powerMonitor
 * 'shutdown' from every NSApp terminate — the tray's «Salir», Cmd+Q,
 * Activity Monitor — so a deliberate quit would read as a session end and
 * bring its services back.
 */
export function routeExits(
  controller: ShutdownController,
  { app, process, powerMonitor }: ExitEmitters,
): void {
  app.on('before-quit', (event) => controller.onBeforeQuit(event));
  process.on('SIGINT', () => controller.onTerminalSignal());
  process.on('SIGTERM', () => controller.onTerminalSignal());
  app.on('browser-window-created', (_event, win) => {
    win.on('query-session-end', () => controller.onSessionEndNotice());
    win.on('session-end', () => controller.onSessionEnd(true));
  });
  if (process.platform !== 'linux') return;
  void app.whenReady().then(() =>
    powerMonitor.on('shutdown', (event) => {
      event?.preventDefault?.();
      controller.onSessionEnd();
    }),
  );
}
