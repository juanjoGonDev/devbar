import { latestWins } from '../latest-wins.js';
import type { PendingReport } from '../../src/ipc-contract.js';
import {
  paintStrip,
  stripIcon,
  stripIconButton,
  stripSpan,
  stripTextButton,
} from './strip.js';

/**
 * The reports DevBar's notices offered («DevBar ha detectado un error»,
 * «<asistente> ha detectado un problema») wait here until the user sends or
 * dismisses them: the strip shows the newest, and how many are behind it.
 * Main keeps the list (src/main/problem-reports.ts) and pushes every change.
 */

const label = (report: PendingReport): string =>
  report.origin.kind === 'error'
    ? 'DevBar ha detectado un error'
    : `«${report.origin.client}» ha detectado un problema`;

function show(pending: readonly PendingReport[]): void {
  const el = document.getElementById('report-strip');
  if (!el) return;
  const newest = pending[0];
  const behind = pending.length - 1;
  paintStrip(
    el,
    newest
      ? [
          stripIcon('triangle-alert', 'strip-warn'),
          // The error's line as the label's tooltip: a fresh span each time,
          // so no older report's line can linger on the strip.
          stripSpan('strip-title', label(newest), newest.detail),
          ...(behind > 0
            ? [
                stripSpan(
                  'strip-muted',
                  `+${String(behind)}`,
                  `${String(behind)} más por revisar`,
                ),
              ]
            : []),
          stripSpan('strip-spacer'),
          stripTextButton(
            'Reportar…',
            () => void window.api.openReport(newest.id),
          ),
          stripIconButton(
            'prestep-cancel',
            'x',
            'Descartar',
            () => void window.api.dismissReport(newest.id),
          ),
        ]
      : null,
  );
}

export function wireReportStrip(): void {
  const pushed = latestWins();
  const initial = pushed.claim();
  window.api
    .pendingReports()
    .then((pending) => {
      if (initial()) show(pending);
    })
    .catch(() => {});
  window.api.onPendingReports((pending) => {
    pushed.invalidate();
    show(pending);
  });
}
