import { errorMessage, type IpcRegistrar } from '../ipc-validators.js';
import { ghBodyError, ghTitleError } from '../../gh-body.js';
import type { ReportOrigin } from '../../ipc-contract.js';
import type { ReportSubject } from '../../report-issue.js';
import type { ProblemReports } from '../problem-reports.js';

/**
 * «Reportar un fallo» and the reports the notices offer: the dialog's
 * sends (gh, the pre-filled form, the clipboard), its preview, and the tray
 * strip's list. Main assembles every report itself; from the renderer it
 * takes a notice's id, and from the config window alone the text its dialog
 * shows, which the host redacts again.
 */
export interface ReportIpcDeps {
  /** Same launch, observable: reportIssue awaits it so a browser that
   *  fails to open surfaces as { ok: false } instead of an unhandled
   *  rejection after a claimed success. */
  openExternalAsync: (url: string) => Promise<unknown>;
  /** Builds the GitHub issue report, copies it to the clipboard and
   *  answers the URL to open (host-provided; see src/report-issue.ts). */
  /** `body` and `about.title`, with gh: what the user reviewed, redacted
   *  again and fitted to GitHub's limits before it is published.
   *  `about.subject`: what a notice offered to report. */
  reportIssue: (
    viaGh: boolean,
    body?: string,
    about?: { title?: string; subject?: ReportSubject | undefined },
  ) => Promise<{
    url: string;
    bodyIncluded: boolean;
    createdWithGh?: boolean;
    ghFailed?: boolean;
    /** gh may have created it: `url` is the issue list to check. */
    ghUncertain?: boolean;
    /** DevBar is quitting: no browser opens. */
    quitting?: boolean;
  }>;
  reportGhAvailable: () => Promise<boolean>;
  /** What the «… ha detectado …» notices offer to report. */
  problemReports: Pick<ProblemReports, 'subject' | 'pending' | 'settle'>;
  /** gh publishes only from the window whose dialog shows the review. */
  isConfigWindowSender: (sender: unknown) => boolean;
  /** `body`: the dialog's text, copied (redacted again) instead. */
  copyReport: (
    subject?: ReportSubject,
    body?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  reportPreview: (subject?: ReportSubject) => {
    text: string;
    errors: number;
    warnings: number;
    /** What gh would publish: the report fitted to GitHub's limit. */
    ghBody: string;
    title: string;
    origin?: ReportOrigin;
  };
}

export function registerReportIpc(
  ipc: IpcRegistrar,
  deps: ReportIpcDeps,
): void {
  // One-click bug report: the host assembles the report (and copies it to
  // the clipboard); here we only route the browser and surface failures.
  // One gh publication at a time: a concurrent request (a second window, a
  // double click) shares the one in flight instead of opening a duplicate.
  let ghReport: Promise<unknown> | null = null;
  ipc.handle('app:reportIssue', (event, options: unknown) => {
    // Only the config window's dialog shows the text before it goes out:
    // gh, and the text it shows, are taken from it alone.
    const fromDialog = deps.isConfigWindowSender(event.sender);
    const { viaGh, subject, title, body } =
      typeof options === 'object' && options !== null
        ? (options as {
            viaGh?: unknown;
            subject?: unknown;
            title?: unknown;
            body?: unknown;
          })
        : {};
    const about = { subject: deps.problemReports.subject(subject) };
    if (viaGh !== true || !fromDialog) {
      // The browser flow: the dialog's text when GitHub would take it,
      // else main's own report.
      const shown = fromDialog && ghBodyError(body) === null;
      return sendReport(false, shown ? String(body) : undefined, {
        ...(shown && ghTitleError(title) === null
          ? { title: String(title) }
          : {}),
        ...about,
      }).then(settled(subject));
    }
    // gh publishes only the body (and title) the user reviewed in the dialog.
    const invalid =
      (title === undefined ? null : ghTitleError(title)) ?? ghBodyError(body);
    if (invalid !== null) return { ok: false, error: invalid };
    ghReport ??= sendReport(true, String(body), {
      ...(title === undefined ? {} : { title: String(title) }),
      ...about,
    })
      .then(settled(subject))
      .finally(() => {
        ghReport = null;
      });
    return ghReport;
  });
  /** A notice's report that went out (an issue, the form, the clipboard)
   *  is no longer pending; one that failed stays. */
  function settled<
    T extends { ok: boolean; createdWithGh?: boolean; copied?: boolean },
  >(id: unknown): (res: T) => T {
    return (res) => {
      if (res.ok || res.createdWithGh || res.copied)
        deps.problemReports.settle(id);
      return res;
    };
  }
  async function sendReport(
    viaGh: boolean,
    body: string | undefined,
    about: { title?: string; subject?: ReportSubject | undefined },
  ) {
    let report: Awaited<ReturnType<ReportIpcDeps['reportIssue']>>;
    try {
      report = await deps.reportIssue(viaGh, body, about);
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    try {
      // Awaited on purpose: the synchronous void-launch could not reject
      // inside a try, so a browser that never opened still answered
      // { ok: true }.
      if (!report.quitting) await deps.openExternalAsync(report.url);
      return {
        ok: true,
        bodyIncluded: report.bodyIncluded,
        ...(report.createdWithGh ? { createdWithGh: true } : {}),
        ...(report.ghFailed ? { ghFailed: true } : {}),
        ...(report.ghUncertain ? { ghUncertain: true } : {}),
      };
    } catch (err) {
      // The report IS on the clipboard already (reportIssue copies before
      // launching): say so, or the renderer would claim total failure and
      // the user would never think of pasting what they have.
      // An issue gh already created stays created: say where it is, so the
      // dialog neither claims a failure nor publishes it again.
      return {
        ok: false,
        copied: true,
        ...(report.createdWithGh
          ? { createdWithGh: true, url: report.url }
          : {}),
        ...(report.ghUncertain ? { ghUncertain: true } : {}),
        error: errorMessage(err),
      };
    }
  }
  // Whether the dialog may offer creating the issue with gh. A probe that
  // throws means no: the browser flow is always there.
  ipc.handle('app:reportGhAvailable', async () => {
    try {
      return await deps.reportGhAvailable();
    } catch {
      return false;
    }
  });
  // Copy-only report: the same clipboard content, nothing opens.
  // The dialog's text, refused when GitHub would not take it; main's own
  // when it sends none (or another window asks).
  ipc.handle('app:copyReport', (event, subject: unknown, body: unknown) => {
    const shown = deps.isConfigWindowSender(event.sender) && body !== undefined;
    const invalid = shown ? ghBodyError(body) : null;
    if (invalid !== null) return { ok: false, error: invalid };
    return deps
      .copyReport(
        deps.problemReports.subject(subject),
        shown ? String(body) : undefined,
      )
      .then(settled(subject));
  });
  // What the report would carry, shown in the dialog before any action.
  ipc.handle('app:reportPreview', (_event, subject: unknown) => {
    try {
      return {
        ok: true,
        ...deps.reportPreview(deps.problemReports.subject(subject)),
      };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  });

  // The reports the notices offered, for the tray; and dismissing one.
  ipc.handle('reports:list', () => deps.problemReports.pending());
  ipc.handle('reports:dismiss', (_event, id: unknown) => {
    deps.problemReports.settle(id);
    return { ok: true };
  });
}
