import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, clipboard } from 'electron';
import {
  createGhIssue,
  execFileRunner,
  fitIssueBody,
  GH_ISSUES_URL,
  GhIssueUncertain,
  ghReady,
} from '../gh-issue.js';
import {
  currentSession,
  previousLogPath,
  readTail,
  recentProblems,
  REPORT_TAIL_BYTES,
} from '../logger.js';
import { enhancedEnv } from '../path-helper.js';
import {
  issueTitle,
  prepareIssueReport,
  reviewedIssueUrl,
} from '../report-issue.js';
import { countProblems } from '../report-problems.js';
import { redactSecrets } from '../report-redaction.js';

/**
 * The «Reportar un fallo» side of the host: it reads the logs, touches the
 * clipboard and runs gh, so the pure logic in src/report-issue.ts stays
 * testable.
 */
export function createReportHost(logFilePath: () => string) {
  /** Assembles the report body the report actions share. */
  const buildReport = () => {
    // Bounded reads from the end: the report only ever uses the last
    // few thousand chars, and one oversized entry must not make the
    // click slurp the whole file.
    const file = logFilePath();
    const problems = recentProblems();
    const ctx = {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron ?? '',
      node: process.versions.node ?? '',
      osRelease: os.release(),
    };
    const report = prepareIssueReport(ctx, readTail(file, REPORT_TAIL_BYTES), {
      problems,
      session: currentSession(),
      previousLog: readTail(previousLogPath(file), REPORT_TAIL_BYTES),
      homeDir: os.homedir(),
    });
    return {
      ...report,
      ctx,
      title: issueTitle(ctx),
      ...countProblems(problems),
    };
  };

  /** gh, run straight (no shell), hidden, bounded, with the shell's PATH. */
  const runFile = execFileRunner(execFile, () => enhancedEnv());
  /** The report gh is creating: a quit ends it, and its temp dir. */
  let reportRun: AbortController | null = null;
  /** DevBar is quitting: no report may start, nor open the browser. */
  let quitting = false;
  const refuseWhileQuitting = (): void => {
    if (quitting) throw new Error('DevBar se está cerrando');
  };

  return {
    /**
     * One-click bug report: markdown (version, platform, app.log tail) to
     * the clipboard ALWAYS, then GitHub's new-issue form — with the body
     * pre-filled when it fits the URL, title-only otherwise. Pure logic in
     * src/report-issue.ts; this only reads the log and touches the OS.
     */
    reportIssue: async (
      viaGh = false,
      body?: string,
    ): Promise<{
      url: string;
      bodyIncluded: boolean;
      createdWithGh?: boolean;
      ghFailed?: boolean;
      ghUncertain?: boolean;
      quitting?: boolean;
    }> => {
      refuseWhileQuitting();
      const report = buildReport();
      // The review is editable: what was typed there is redacted again.
      const reviewed =
        body === undefined ? undefined : redactSecrets(body, os.homedir());
      // Awaited: the caller promises the report is on the clipboard before
      // the browser opens, and a refused write must fail the report. A text
      // the user reviewed is the one copied, and pre-filled if gh fails.
      await clipboard.writeText(reviewed ?? report.clipboardText);
      refuseWhileQuitting(); // it began while the write was pending
      const prefilled =
        reviewed === undefined
          ? { url: report.url, bodyIncluded: report.bodyIncluded }
          : reviewedIssueUrl(report.ctx, reviewed);
      // Only when the dialog announced it: gh publishes with no review.
      if (!viaGh) return prefilled;
      reportRun = new AbortController();
      try {
        const url = await createGhIssue(
          {
            run: runFile,
            // mkdtemp: a private (0700) dir no other user can pre-place a
            // file or link in; 'wx' refuses anything already there.
            makeTempDir: () =>
              fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-issue-')),
            writeFile: (target, text) =>
              fs.writeFileSync(target, text, { mode: 0o600, flag: 'wx' }),
            removeDir: (dir) =>
              fs.rmSync(dir, { recursive: true, force: true }),
          },
          { title: report.title, body: reviewed ?? report.clipboardText },
          reportRun.signal,
        );
        return { url, bodyIncluded: true, createdWithGh: true };
      } catch (err) {
        console.warn(
          `[report] gh no pudo crear el issue: ${err instanceof Error ? err.message : String(err)}`,
        );
        // It may exist: show the issue list rather than a second form.
        if (err instanceof GhIssueUncertain)
          return {
            url: GH_ISSUES_URL,
            bodyIncluded: true,
            ghUncertain: true,
            ...(quitting ? { quitting: true } : {}),
          };
        return { ...prefilled, ghFailed: true };
      } finally {
        reportRun = null;
      }
    },
    /** DevBar is quitting: no gh run outlives it, and none starts. */
    abortReport: (): void => {
      quitting = true;
      reportRun?.abort();
    },
    /** Whether the report can be created with the user's gh CLI. */
    reportGhAvailable: (): Promise<boolean> => ghReady(runFile),
    /** Copy-only variant: same report, no browser launch — the user pastes
     *  it wherever they prefer. */
    copyReport: async (): Promise<{ ok: boolean; error?: string }> => {
      try {
        await clipboard.writeText(buildReport().clipboardText);
        return { ok: true };
      } catch (error: unknown) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    /** What the report would carry, for the dialog to show before any
     *  action: the full clipboard text and how many problems it lists. */
    reportPreview: (): {
      text: string;
      errors: number;
      warnings: number;
      ghBody: string;
    } => {
      const { clipboardText, errors, warnings } = buildReport();
      return {
        text: clipboardText,
        errors,
        warnings,
        // What gh would publish: shown for review before anything is sent.
        ghBody: fitIssueBody(clipboardText),
      };
    },
  };
}
