import type { SimpleResult } from './simple-result.js';

/** Where the report a notice opened came from: an error DevBar recorded,
 *  or an assistant, by the name the user approved it under. */
export type ReportOrigin =
  { kind: 'error' } | { kind: 'assistant'; client: string };

/** A report a «… ha detectado …» notice offered that the user has neither
 *  sent nor dismissed yet: the tray lists them until then. */
export interface PendingReport {
  id: string;
  origin: ReportOrigin;
  /** The error's first line, redacted; empty for an assistant's report. */
  detail: string;
}

/** «Reportar un fallo» and the reports the notices offer (part of
 *  `DevBarApi`). */
export interface ReportsApi {
  /** Copies the bug report to the clipboard and opens GitHub's new-issue
   *  form; bodyIncluded says whether the body rides in the URL or the
   *  user has to paste it. */
  /** With gh, `body` and `title` are what the user reviewed; main redacts
   *  them again and fits them to GitHub's limits before publishing.
   *  `subject` is the id of the report a notice opened. */
  reportIssue(options?: {
    viaGh?: boolean;
    body?: string;
    title?: string;
    subject?: string;
  }): Promise<{
    ok: boolean;
    bodyIncluded?: boolean;
    /** `viaGh` worked: the issue exists (its page may have failed to
     *  open: then `ok` is false and `url` names it). */
    createdWithGh?: boolean;
    url?: string;
    /** `viaGh` failed: the pre-filled form opened instead. */
    ghFailed?: boolean;
    /** gh may have created the issue (it timed out, or gave no URL): the
     *  issue list opened, to check, instead of a second form. */
    ghUncertain?: boolean;
    /** True when the failure happened AFTER the copy: the report is on
     *  the clipboard and manual pasting remains an option. */
    copied?: boolean;
    error?: string;
  }>;
  /** Whether gh is installed and logged in, so `reportIssue` may create
   *  the issue directly with the user's account. */
  reportGhAvailable(): Promise<boolean>;
  /** Same report to the clipboard, but nothing opens: for the user who
   *  prefers pasting it wherever they like. */
  copyReport(
    subject?: string,
    body?: string,
  ): Promise<{ ok: boolean; error?: string }>;
  /** The report text as it would be copied, plus how many recent errors
   *  and warnings it lists — for the dialog, before any action. */
  reportPreview(subject?: string): Promise<{
    ok: boolean;
    text?: string;
    errors?: number;
    warnings?: number;
    /** What gh would publish, for the review before it does. */
    ghBody?: string;
    title?: string;
    /** Set when a notice opened it: who detected the problem. */
    origin?: ReportOrigin;
    error?: string;
  }>;
  /** Opens the settings window on the report a notice offered. */
  openReport(id: string): Promise<SimpleResult>;
  /** Reports the notices offered, still to send or dismiss; newest first. */
  pendingReports(): Promise<PendingReport[]>;
  onPendingReports(callback: (pending: PendingReport[]) => void): () => void;
  /** The user does not want to report it: it stops being pending. */
  dismissReport(id: string): Promise<SimpleResult>;
}
