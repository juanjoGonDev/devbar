import type { ProblemEntry } from '../error-journal.js';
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
 * They must never nag: the same error is offered once per run, different
 * errors at most one per ERROR_NOTICE_GAP_MS, and each assistant gets one
 * report per ASSISTANT_NOTICE_GAP_MS.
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
}

export interface ProblemReports {
  /** An error DevBar just recorded: maybe a notice. */
  errorRecorded: (entry: ProblemEntry) => void;
  /** An assistant's report: false when it already sent one too recently. */
  assistantProposed: (draft: AssistantDraft) => boolean;
  /** The report behind a notice's id. */
  subject: (id: string) => ReportSubject | undefined;
}

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

export function createProblemReports(deps: ProblemReportsDeps): ProblemReports {
  const subjects = new Map<string, ReportSubject>();
  /** Errors already offered this run, numbers aside (pids, ports, counts). */
  const offered = new Set<string>();
  let lastErrorNotice = Number.NEGATIVE_INFINITY;
  const lastByClient = new Map<string, number>();

  const keep = (subject: ReportSubject): string => {
    const id = deps.newId();
    subjects.set(id, subject);
    // A Map iterates in insertion order: the first key is the oldest.
    for (const old of subjects.keys()) {
      if (subjects.size <= MAX_SUBJECTS) break;
      subjects.delete(old);
    }
    return id;
  };

  return {
    errorRecorded: (entry) => {
      const key = `${entry.source}\n${firstLine(entry.message).replace(/\d+/g, '#')}`;
      if (offered.has(key) || !deps.canNotify()) return;
      if (deps.now() - lastErrorNotice < ERROR_NOTICE_GAP_MS) return;
      offered.add(key);
      lastErrorNotice = deps.now();
      const line = oneLine(
        redactSecrets(firstLine(entry.message), deps.homeDir),
        NOTICE_LINE_CHARS,
      ).replace(/[\s.:]+$/, '');
      deps.notify({
        title: 'DevBar ha detectado un error',
        body: `${line}. ¿Quieres reportarlo?`,
        cta: 'Reportar…',
        action: `report:${keep({ kind: 'error', problem: entry })}`,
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
        action: `report:${keep({ kind: 'assistant', ...draft })}`,
      });
      return true;
    },
    subject: (id) => subjects.get(id),
  };
}
