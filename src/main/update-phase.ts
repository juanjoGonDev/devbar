import type { UpdatePhase } from '../ipc-contract.js';
import { isOfflineError } from '../update-check.js';
import { errorMessage } from './ipc-validators.js';

/**
 * The single holder of the update state machine (see `UpdatePhase`). Every
 * transition is pushed to the renderers, and every failure is logged here —
 * one place, one `[updates]` prefix — so the reason always reaches app.log
 * (the logger tees console) whichever step failed.
 */

export interface PhaseStore {
  get: () => UpdatePhase;
  /** `level` 'warn' logs a failure that is not DevBar's fault: only an
   *  error offers a bug report. */
  set: (next: UpdatePhase, level?: 'warn' | 'error') => void;
}

const FAILURES = new Set<UpdatePhase['state']>([
  'check-failed',
  'download-failed',
  'verify-failed',
  'install-failed',
]);

export function createPhaseStore(
  push: (phase: UpdatePhase) => void,
): PhaseStore {
  let current: UpdatePhase = { state: 'idle' };
  return {
    get: () => current,
    set(next, level = 'error') {
      current = next;
      if (isFailurePhase(next) && 'reason' in next) {
        const version = phaseVersion(next);
        console[level](
          `[updates] ${next.state}${version ? ` v${version}` : ''}: ${next.reason}`,
        );
      }
      push(next);
    },
  };
}

/**
 * A failed check: its phase when nothing the user must act on holds the slot,
 * a log line otherwise. No network yet (a boot, a wake) is no DevBar bug: a
 * warning offers no bug report, and the loop checks again in five minutes.
 */
export function failCheck(phase: PhaseStore, err: unknown): void {
  const reason = errorMessage(err);
  const level = isOfflineError(err) ? 'warn' : 'error';
  if (isSettledPhase(phase.get()))
    phase.set({ state: 'check-failed', reason }, level);
  else console[level](`[updates] check-failed: ${reason}`);
}

export function isFailurePhase(phase: UpdatePhase): boolean {
  return FAILURES.has(phase.state);
}

/** Phases a new check may replace: nothing the user still has to act on. */
export function isSettledPhase(phase: UpdatePhase): boolean {
  return (
    phase.state === 'idle' ||
    phase.state === 'checking' ||
    phase.state === 'check-failed' ||
    phase.state === 'available'
  );
}

/** Something is running: a second apply must not start a parallel one. */
export function isBusyPhase(phase: UpdatePhase): boolean {
  return (
    phase.state === 'downloading' ||
    phase.state === 'verifying' ||
    phase.state === 'installing' ||
    phase.state === 'restarting'
  );
}

export function phaseVersion(phase: UpdatePhase): string | null {
  return 'version' in phase ? phase.version : null;
}
