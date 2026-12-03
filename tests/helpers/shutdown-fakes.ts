/**
 * The shutdown controller over recorded fakes: what it calls, in order, the
 * resume flushes it writes, and a stopAll a test can hold or answer.
 */
import {
  createShutdownController,
  type ShutdownDeps,
} from '../../src/main/shutdown.js';
import type {
  ResumeExitReason,
  ResumeExtras,
} from '../../src/session-resume.js';

interface Flush {
  exit: ResumeExitReason;
  ids: readonly string[] | undefined;
  extras?: ResumeExtras | undefined;
}

export function shutdownHarness(overrides: Partial<ShutdownDeps> = {}) {
  const flushes: Flush[] = [];
  const calls: string[] = [];
  let stopAllResult = { ok: true, failed: [] as string[] };
  let stopAllDelay: Promise<void> | null = null;
  const deps: ShutdownDeps = {
    isPrimary: true,
    smokeMode: false,
    repoWatcher: { closeAll: () => calls.push('closeAll') },
    remoteServer: {
      close: () => {
        calls.push('remoteClose');
        return Promise.resolve();
      },
    },
    workflowRunner: {
      shutdown: () => calls.push('wfShutdown'),
      anyRunning: () => false,
      cancelAll: () => calls.push('cancel'),
    },
    processManager: {
      shutdown: () => calls.push('pmShutdown'),
      endsWithDevBar: () => false,
      runningIds: () => [],
      stopAll: async () => {
        if (stopAllDelay) await stopAllDelay;
        return stopAllResult;
      },
      forceKillAll: () => calls.push('forceKillAll'),
    },
    sessionResume: () => ({
      flush: (exit, ids, extras) => {
        flushes.push({ exit, ids, ...(extras ? { extras } : {}) });
        return true;
      },
      snapshot: (exit, ids, extras) => {
        calls.push('snapshot');
        flushes.push({ exit, ids, ...(extras ? { extras } : {}) });
        return true;
      },
    }),
    runningSet: () => ({
      services: ['cmd:g1:web', 'cmd:g1:api'],
      actions: [],
      workflows: [],
    }),
    releaseConfigCloseGuard: () => calls.push('releaseGuard'),
    stopUpdates: () => calls.push('stopUpdates'),
    abortReport: () => calls.push('abortReport'),
    stopSchedules: () => calls.push('stopSchedules'),
    appQuit: () => calls.push('quit'),
    processExit: (code) => calls.push(`exit:${code}`),
    setTimer: (fn) => {
      calls.push('timer');
      return fn;
    },
    ...overrides,
  };
  return {
    controller: createShutdownController(deps),
    flushes,
    calls,
    setStopAll: (value: { ok: boolean; failed: string[] }) => {
      stopAllResult = value;
    },
    blockStopAll: (promise: Promise<void>) => {
      stopAllDelay = promise;
    },
  };
}
