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
/** Reports a notice can still open, per kind (errors never push out an
 *  assistant's draft); older ones fall back to a plain one. */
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
  /** The dev panel's simulations: forget what was offered and when, so the
   *  next notice shows at once. */
  resetLimits: () => void;
}

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

export function createProblemReports(deps: ProblemReportsDeps): ProblemReports {
  const subjects = new Map<string, ReportSubject>();
  /** Oldest first, like `subjects`; a subset of them. */
  const pending = new Map<string, PendingReport>();
  /** Errors already offered this run, numbers aside (pids, ports, counts),
   *  and whether their notice was shown; bounded with their reports. */
  const offered = new Map<string, { id: string; notified: boolean }>();
  const offeredKey = new Map<string, string>();
  let lastErrorNotice = Number.NEGATIVE_INFINITY;
  const lastByClient = new Map<string, number>();
  /** Per assistant, the report whose notice failed to show, and when: its
   *  retry within the gap opens that report instead of another one. */
  const unshown = new Map<string, { id: string; at: number }>();

  const list = (): PendingReport[] => [...pending.values()].reverse();

  const forget = (id: string): void => {
    subjects.delete(id);
    pending.delete(id);
    const key = offeredKey.get(id);
    if (key === undefined) return;
    offered.delete(key);
    offeredKey.delete(id);
  };

  /** Keeps the report a new notice offers, pending, and answers its id;
   *  the caller pushes the list once its own bookkeeping is done, so a push
   *  that throws cannot undo it. Over the bound, the oldest of its kind the
   *  user already dealt with goes first, else the oldest of its kind. */
  const offer = (subject: ReportSubject, detail: string): string => {
    const id = deps.newId();
    subjects.set(id, subject);
    pending.set(id, { id, origin: originOf(subject), detail });
    // A Map iterates in insertion order: oldest first.
    const kind = [...subjects]
      .filter(([, kept]) => kept.kind === subject.kind)
      .map(([kept]) => kept);
    if (kind.length > MAX_SUBJECTS)
      forget(kind.find((kept) => !pending.has(kept)) ?? kind[0] ?? id);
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
        offeredKey.set(seen.id, key);
        deps.changed(list());
      }
      const now = deps.now();
      if (
        seen.notified ||
        !pending.has(seen.id) ||
        now - lastErrorNotice < ERROR_NOTICE_GAP_MS
      )
        return;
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
      // Only once it showed: a notice that failed (it threw) is tried again
      // the next time, still pending, with no gap to wait.
      seen.notified = true;
      lastErrorNotice = now;
    },
    assistantProposed: (draft) => {
      const now = deps.now();
      const last = lastByClient.get(draft.client);
      if (
        !deps.canNotify() ||
        (last !== undefined && now - last < ASSISTANT_NOTICE_GAP_MS)
      )
        return false;
      // Only the name the user approved it under, and no format characters
      // (a right-to-left override could make it read as DevBar's own): the
      // assistant's own text waits in the report, labelled and reviewed.
      const client =
        oneLine(draft.client.replace(/\p{Cf}/gu, ''), CLIENT_NAME_CHARS) ||
        'Un asistente';
      const failed = unshown.get(draft.client);
      const retried =
        failed &&
        pending.has(failed.id) &&
        now - failed.at < ASSISTANT_NOTICE_GAP_MS
          ? failed.id
          : undefined;
      const id = retried ?? offer({ kind: 'assistant', ...draft, client }, '');
      if (!retried) {
        // Before the push: a push that throws is retried on this report too.
        unshown.set(draft.client, { id, at: now });
        deps.changed(list());
      }
      deps.notify({
        title: `«${client}» ha detectado un problema`,
        body: 'Propone reportar un fallo de DevBar. Revisa su informe antes de publicarlo.',
        cta: 'Revisar…',
        action: `report:${id}`,
      });
      // Only once it showed, as for an error; the report stays pending.
      unshown.delete(draft.client);
      lastByClient.set(draft.client, now);
      return true;
    },
    subject: (id) => (isReportId(id) ? subjects.get(id) : undefined),
    pending: list,
    settle: (id) => {
      if (isReportId(id) && pending.delete(id)) deps.changed(list());
    },
    resetLimits: () => {
      offered.clear();
      offeredKey.clear();
      lastByClient.clear();
      unshown.clear();
      lastErrorNotice = Number.NEGATIVE_INFINITY;
    },
  };
}
