import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { app } from 'electron';
import { onErrorRecorded } from '../logger.js';
import {
  createProblemReports,
  type ProblemReports,
} from './problem-reports.js';
import { sendToRenderers } from './renderer-bus.js';
import { isSmokeMode } from './smoke-mode.js';

/**
 * The report notices over the real app: every error the logger records may
 * become one, shown as a desktop banner whose button opens the report, and
 * listed in the tray (`reports:list`) until it is sent or dismissed. None
 * before the app is ready, in smoke mode (CI) or once any shutdown has begun
 * (a quit, a signal, a logoff: a notice would outlive DevBar); those errors
 * are still in the report.
 */
export function noticesFor(
  notifications: {
    showBannerNotification(
      title: string,
      body: string,
      options: { cta: { label: string; action: string }; record: false },
    ): void;
  },
  registry: Parameters<typeof sendToRenderers>[0],
  /** src/main/shutdown.ts: 'idle' until any exit path starts cleaning up. */
  shutdownPhase: () => string,
): ProblemReports {
  const quiet = isSmokeMode(process.argv, process.env);
  const reports = createProblemReports({
    now: () => Date.now(),
    newId: () => randomUUID(),
    homeDir: os.homedir(),
    canNotify: () => !quiet && app.isReady() && shutdownPhase() === 'idle',
    // Desktop only: the report is reviewed and published from DevBar.
    notify: ({ title, body, cta, action }) =>
      notifications.showBannerNotification(title, body, {
        cta: { label: cta, action },
        record: false,
      }),
    changed: (pending) => sendToRenderers(registry, 'reports:list', pending),
  });
  onErrorRecorded(reports.errorRecorded);
  return reports;
}
