import type { ProblemEntry } from '../error-journal.js';
import type { PendingReport, ReportOrigin } from '../ipc-contract.js';
import { oneLine, type ReportSubject } from '../report-issue.js';
import { redactSecrets } from '../report-redaction.js';

/**
 * The notices that offer a bug report: «DevBar ha detectado un error» when
 * DevBar records an error, and «<asistente> ha detectado un problema» when a
 * connected assistant proposes one (MCP). Each notice carries the id of the
 * report it opens; the report itself stays here, in main, so the renderer
 * only ever hands an opaque id back and an assistant's text is published
 * only after the user reviewed it in DevBar.
 *
 * What a notice offered stays pending (the tray lists it) until the user
 * sends the report or dismisses it. Notices must never nag: each error is
 * offered once per run and notified at most once, at most one error notice
 * per ERROR_NOTICE_GAP_MS (one that had to wait is notified when it happens
 * again, if still pending), and each assistant gets one report per
 * ASSISTANT_NOTICE_GAP_MS.
 */

/** At most one «DevBar ha detectado un error» per this long. */
export const ERROR_NOTICE_GAP_MS = 30 * 60_000;
/** At most one report per assistant per this long. */
export const ASSISTANT_NOTICE_GAP_MS = 5 * 60_000;
/** Reports a notice can still open; older ones fall back to a plain one. */
const MAX_SUBJECTS = 20;
const NOTICE_LINE_CHARS = 120;
const CLIENT_NAME_CHARS = 60;

export interface AssistantDraft {
  client: string;
  title: string;
  description: string;
  steps?: string | undefined;
}

/** What the ids main hands out look like: anything else is not one. */
export function isReportId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
}

/** Who detected what a report is about. */
export function originOf(subject: ReportSubject): ReportOrigin {
  return subject.kind === 'assistant'
    ? { kind: 'assistant', client: subject.client }
    : { kind: 'error' };
}

interface Notice {
  title: string;
  body: string;
  cta: string;
  /** `report:<id>`: opens the report about it. */
  action: string;
}

interface ProblemReportsDeps {
  now(): number;
  newId(): string;
  /** Replaced by `~` in what a notice shows. */
  homeDir: string;
  /** False while no notice may show (not ready, closing): nothing is
   *  offered then, so the error can still be offered later. */
  canNotify(): boolean;
  notify(notice: Notice): void;
  /** The pending reports changed (newest first). */
  changed(pending: PendingReport[]): void;
}

export interface ProblemReports {
  /** An error DevBar just recorded: maybe a notice. */
  errorRecorded: (entry: ProblemEntry) => void;
  /** An assistant's report: false when it already sent one too recently. */
  assistantProposed: (draft: AssistantDraft) => boolean;
  /** The report behind a notice's id; none for anything else. */
  subject: (id: unknown) => ReportSubject | undefined;
  /** What the notices offered and the user has not dealt with, newest first. */
  pending: () => PendingReport[];
  /** The user sent that report, or dismissed it: no longer pending. */
  settle: (id: unknown) => void;
}

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

export function createProblemReports(deps: ProblemReportsDeps): ProblemReports {
  const subjects = new Map<string, ReportSubject>();
  /** Oldest first, like `subjects`; a subset of them. */
  const pending = new Map<string, PendingReport>();
  /** Errors already offered this run, numbers aside (pids, ports, counts),
   *  and whether their notice was shown. */
  const offered = new Map<string, { id: string; notified: boolean }>();
  let lastErrorNotice = Number.NEGATIVE_INFINITY;
  const lastByClient = new Map<string, number>();

  const list = (): PendingReport[] => [...pending.values()].reverse();

  /** Keeps the report a new notice offers, pending, and answers its id. */
  const offer = (subject: ReportSubject, detail: string): string => {
    const id = deps.newId();
    subjects.set(id, subject);
    pending.set(id, { id, origin: originOf(subject), detail });
    // A Map iterates in insertion order: the first key is the oldest.
    for (const old of subjects.keys()) {
      if (subjects.size <= MAX_SUBJECTS) break;
      subjects.delete(old);
      pending.delete(old);
    }
    deps.changed(list());
    return id;
  };

  return {
    errorRecorded: (entry) => {
      if (!deps.canNotify()) return;
      const key = `${entry.source}\n${firstLine(entry.message).replace(/\d+/g, '#')}`;
      const line = oneLine(
        redactSecrets(firstLine(entry.message), deps.homeDir),
        NOTICE_LINE_CHARS,
      ).replace(/[\s.:]+$/, '');
      let seen = offered.get(key);
      if (!seen) {
        seen = {
          id: offer({ kind: 'error', problem: entry }, line),
          notified: false,
        };
        offered.set(key, seen);
      }
      if (
        seen.notified ||
        !pending.has(seen.id) ||
        deps.now() - lastErrorNotice < ERROR_NOTICE_GAP_MS
      )
        return;
      seen.notified = true;
      lastErrorNotice = deps.now();
      const ask = '¿Quieres reportarlo?';
      deps.notify({
        title: 'DevBar ha detectado un error',
        body: !line
          ? ask
          : line.endsWith('…')
            ? `${line} ${ask}`
            : `${line}. ${ask}`,
        cta: 'Reportar…',
        action: `report:${seen.id}`,
      });
    },
    assistantProposed: (draft) => {
      const last = lastByClient.get(draft.client);
      if (
        !deps.canNotify() ||
        (last !== undefined && deps.now() - last < ASSISTANT_NOTICE_GAP_MS)
      )
        return false;
      lastByClient.set(draft.client, deps.now());
      // Only the name the user approved it under: the assistant's own text
      // waits in the report, where it is labelled and reviewed.
      deps.notify({
        title: `«${oneLine(draft.client, CLIENT_NAME_CHARS)}» ha detectado un problema`,
        body: 'Propone reportar un fallo de DevBar. Revisa su informe antes de publicarlo.',
        cta: 'Revisar…',
        action: `report:${offer({ kind: 'assistant', ...draft }, '')}`,
      });
      return true;
    },
    subject: (id) => (isReportId(id) ? subjects.get(id) : undefined),
    pending: list,
    settle: (id) => {
      if (isReportId(id) && pending.delete(id)) deps.changed(list());
    },
  };
}
