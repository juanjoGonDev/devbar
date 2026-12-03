/**
 * The "Reportar fallo en GitHub" flow, as pure functions: the report is a
 * GitHub-shaped markdown body built from the app version, the platform and
 * the tail of app.log. It is written to the CLIPBOARD first (always, and
 * complete), then GitHub is opened with the title and as much of the body
 * as its URL limit takes — the log excerpt is TRIMMED to fit, never
 * dropped for being too long. Only when not even the log-less body fits
 * does the form open bare and the user paste (Ctrl+V) into the box GitHub
 * left them in.
 *
 * Nothing here touches Electron or the filesystem: the caller reads the log
 * and puts the clipboard text where it belongs.
 */

import type { ProblemEntry } from './error-journal.js';
import {
  fenceFor,
  formatProblem,
  problemsSection,
  URL_ENTRY_CHARS,
} from './report-problems.js';
import { redactSecrets } from './report-redaction.js';

const ISSUES_URL = 'https://github.com/juanjoGonDev/devbar/issues/new';

/**
 * The ceiling is GITHUB'S, not the browser's: the new-issue endpoint sits
 * behind a classic ~8 KB request-line limit and answers an error page long
 * before any desktop browser would complain. Measured with curl against
 * https://github.com/juanjoGonDev/devbar/issues/new:
 *
 *     ~6 070 chars   → 302 (the form opens)
 *     ~7 070-7 570   → 500
 *     ~8 270 and up  → 414 URI Too Large
 *
 * 6500 is therefore the honest budget, with margin inside the range that
 * still works. Raising it per browser cannot help: what refuses the
 * request is the server, so a bigger URL only buys the user an error page
 * where the form should have been.
 */
export const MAX_URL_CHARS = 6500;

/** Windows' shell.openExternal refuses URLs over 2081 characters outright:
 *  a pre-filled form between both limits would fail to OPEN instead of
 *  falling back to the clipboard. Stay under with margin. */
export const MAX_URL_CHARS_WINDOWS = 2000;

/** The URL budget for a platform: Windows is capped near its own launch
 *  limit, everywhere else GitHub's ceiling is what binds. */
export function maxUrlCharsFor(platform: string): number {
  return platform === 'win32' ? MAX_URL_CHARS_WINDOWS : MAX_URL_CHARS;
}

/** How much of app.log rides on the clipboard (always, and complete). The
 *  URL carries the longest END of this same tail that its budget allows. */
export const CLIPBOARD_TAIL_LINES = 400;
export const CLIPBOARD_TAIL_CHARS = 12_000;

/** The previous session's log rides on the clipboard only, shorter. */
const PREVIOUS_TAIL_LINES = 100;
const PREVIOUS_TAIL_CHARS = 4_000;

/** Optional report sections beyond the current log tail. */
interface ReportExtras {
  /** Recent warn/error entries, oldest first (as the journal keeps them). */
  problems?: readonly ProblemEntry[];
  /** The current session id, to tell its entries from older ones. */
  session?: string;
  /** app.previous.log, when there is one. */
  previousLog?: string | null;
  /** This machine's home dir: replaced by `~` wherever it appears. */
  homeDir?: string;
}

/** Pre-rendered sections handed to `buildIssueBody`. */
interface BodySections {
  problems?: string;
  previousLogTail?: string;
}

/**
 * What a report is about beyond the user's own words: an error DevBar
 * recorded, or a problem a connected assistant (MCP) found. An assistant's
 * text is untrusted: it is redacted like the log, only ever rendered as
 * code, and published only when the user does it from DevBar.
 */
export type ReportSubject =
  | { kind: 'error'; problem: ProblemEntry }
  | {
      kind: 'assistant';
      client: string;
      title: string;
      description: string;
      steps?: string | undefined;
    };

interface IssueContext {
  version: string;
  platform: string;
  arch: string;
  electron: string;
  node: string;
  osRelease: string;
  subject?: ReportSubject | undefined;
  /** The title the user reviewed: it wins over the derived one. */
  title?: string | undefined;
}

const SUBJECT_TITLE_CHARS = 100;
const ERROR_TITLE_CHARS = 80;
const CLIENT_NAME_CHARS = 60;

/** One line, no control characters, at most `max` chars. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, '')}…`;
}

export function issueTitle(ctx: IssueContext): string {
  if (ctx.title) return ctx.title;
  const where = `DevBar ${ctx.version} (${ctx.platform}-${ctx.arch})`;
  const subject = ctx.subject;
  if (subject?.kind === 'error')
    return `Error en ${where}: ${oneLine(subject.problem.message.split('\n')[0] ?? '', ERROR_TITLE_CHARS)}`;
  if (subject?.kind === 'assistant')
    return `${oneLine(subject.title, SUBJECT_TITLE_CHARS)} — ${where}`;
  return `Reporte de fallo — ${where}`;
}

/**
 * The most recent end of the log: the last `maxLines` lines, capped at
 * `maxChars` again from the end (a single enormous line must not eat the
 * budget). Empty or missing logs simply leave the section out.
 */
export function keepTail(
  log: string | null | undefined,
  maxLines: number,
  maxChars: number,
): string {
  if (!log) return '';
  const lines = log.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '')
    lines.pop();
  let tail = lines.slice(-maxLines).join('\n');
  if (tail.length > maxChars) {
    tail = tail.slice(-maxChars);
    // A char-budget cut that lands between the two halves of a surrogate
    // pair (an emoji at the boundary) leaves a lone low surrogate — and
    // encodeURIComponent refuses to encode one, killing the whole report.
    // Drop the orphaned half.
    const head = tail.codePointAt(0) ?? 0;
    if (head >= 0xdc00 && head <= 0xdfff) tail = tail.slice(1);
  }
  return tail;
}

function environmentSection(ctx: IssueContext): string {
  return [
    '### Entorno',
    '',
    `- DevBar: ${ctx.version}`,
    `- Sistema: ${ctx.platform} ${ctx.arch} (${ctx.osRelease})`,
    `- Electron ${ctx.electron} / Node ${ctx.node}`,
  ].join('\n');
}

/**
 * Text rendered as code, never as Markdown: it can carry ``` runs (a log
 * may quote markdown, an assistant may write anything), so the fence must
 * be strictly longer than any of them.
 */
function fenced(text: string): string[] {
  const fence = fenceFor(text);
  return [`${fence}text`, text, fence];
}

function fencedLog(heading: string, text: string): string[] {
  return ['', heading, '', ...fenced(text)];
}

/** A client's name that can neither mention, link nor break the quote. */
function clientLabel(name: string): string {
  return (
    oneLine(name.replace(/[^\p{L}\p{N} ._-]/gu, ''), CLIENT_NAME_CHARS) ||
    'sin nombre'
  );
}

/** «¿Qué ha pasado?» and «Pasos para reproducirlo», per subject. */
function subjectSections(subject?: ReportSubject): string[] {
  const what = ['### ¿Qué ha pasado?', ''];
  const steps = ['', '### Pasos para reproducirlo', ''];
  if (subject?.kind === 'assistant')
    return [
      ...what,
      '> [!WARNING]',
      `> Texto generado por un asistente de IA («${clientLabel(subject.client)}») conectado a DevBar por MCP, sin verificar.`,
      '',
      ...fenced(subject.description),
      ...steps,
      ...(subject.steps?.trim()
        ? fenced(subject.steps)
        : ['(el asistente no los ha indicado)']),
    ];
  return [
    ...what,
    ...(subject?.kind === 'error'
      ? [
          'DevBar ha detectado este error. Si sabes qué estabas haciendo, añádelo aquí.',
          '',
          ...fenced(formatProblem(subject.problem, subject.problem.session)),
        ]
      : ['(describe el problema)']),
    ...steps,
    '(opcional: cómo provocarlo)',
  ];
}

/**
 * The markdown body: what the issue template would ask for, pre-answered.
 * Order is priority: template, environment, recent problems, log tail —
 * the previous session's log last (it only ever rides on the clipboard).
 */
export function buildIssueBody(
  ctx: IssueContext,
  logTail?: string | null,
  extra: BodySections = {},
): string {
  const sections = [
    ...subjectSections(ctx.subject),
    '',
    environmentSection(ctx),
  ];
  if (extra.problems) sections.push('', extra.problems);
  if (logTail && logTail.trim())
    sections.push(...fencedLog('### Log de la app (últimas líneas)', logTail));
  if (extra.previousLogTail && extra.previousLogTail.trim())
    sections.push(
      ...fencedLog(
        '### Log de la sesión anterior (últimas líneas)',
        extra.previousLogTail,
      ),
    );
  return sections.join('\n');
}

/** No line cap: `keepTail` is being asked for a character budget only. */
const NO_LINE_LIMIT = Number.MAX_SAFE_INTEGER;

/** The form with the title alone: what is left when no body fits. */
function issueUrl(ctx: IssueContext): string {
  return `${ISSUES_URL}?title=${encodeURIComponent(issueTitle(ctx))}`;
}

function issueUrlWithBody(
  ctx: IssueContext,
  logTail: string,
  problems?: string,
): string {
  return `${issueUrl(ctx)}&body=${encodeURIComponent(
    buildIssueBody(ctx, logTail, problems ? { problems } : {}),
  )}`;
}

/** How much of a fitted excerpt may be spent to start it on a whole line. */
const LINE_BOUNDARY_COST = 0.1;

/**
 * Keep the excerpt from opening mid-line: a log that starts on half a
 * timestamp reads like a corrupted paste. Only when the first newline is
 * NEAR the cut — dropping a long first line would cost more log than the
 * tidiness is worth — and never when the cut already landed on a boundary.
 */
function openOnLineBoundary(full: string, kept: string): string {
  if (kept.length >= full.length) return kept;
  if (full[full.length - kept.length - 1] === '\n') return kept;
  const newline = kept.indexOf('\n');
  if (newline === -1) return kept;
  const whole = kept.slice(newline + 1);
  return whole.length >= kept.length * (1 - LINE_BOUNDARY_COST) ? whole : kept;
}

/**
 * The longest END of `tail` whose ENCODED url stays inside `budget`.
 * Encoding is what overflows, never the raw size: a space triples (%20)
 * and an accent multiplies by six to nine, so 3000 plain characters can
 * encode past 6000 — which is why a fixed character slice either wasted
 * most of the budget or blew it, and the whole body was dropped. A halving
 * search over the kept length instead: bounded by construction (the
 * interval strictly shrinks, so ~log2(tail.length) probes), and every cut
 * goes through `keepTail`, which is what keeps one from orphaning half a
 * surrogate pair. Answers '' when not even a fragment fits — the body then
 * rides with the environment alone.
 *
 * The caller must have checked that the log-less body fits.
 */
function fitTailToBudget(
  ctx: IssueContext,
  tail: string,
  budget: number,
  problems?: string,
): string {
  const fits = (candidate: string): boolean =>
    issueUrlWithBody(ctx, candidate, problems).length <= budget;
  if (fits(tail)) return tail;
  let kept = 0;
  let over = tail.length;
  while (over - kept > 1) {
    const middle = Math.floor((kept + over) / 2);
    const candidate = keepTail(tail, NO_LINE_LIMIT, middle);
    if (fits(candidate)) kept = middle;
    else over = middle;
  }
  return kept === 0
    ? ''
    : openOnLineBoundary(tail, keepTail(tail, NO_LINE_LIMIT, kept));
}

interface PreparedIssue {
  /** Where to send the browser. */
  url: string;
  /** False only when not even the log-less body fit the URL: the form
   *  opens with the title alone and the user pastes the rest. True may
   *  still carry a SHORTENED excerpt — the clipboard has it whole. */
  bodyIncluded: boolean;
  /** What was copied to the clipboard (full report, longer log tail). */
  clipboardText: string;
  /** The issue title, from the redacted subject. */
  title: string;
}

/** Redacted, and a lone surrogate (an assistant's JSON or an error can carry
 *  one) replaced: it would make encodeURIComponent throw and the whole
 *  report unusable. A valid pair, an emoji, stays. */
export const safeText = (text: string, homeDir?: string): string =>
  redactSecrets(text, homeDir).replace(/\p{Cs}/gu, '\uFFFD');

/** The subject redacted like the log: every text in it may hold secrets. */
function safeSubject(
  subject: ReportSubject | undefined,
  homeDir?: string,
): ReportSubject | undefined {
  const redact = (text: string): string => safeText(text, homeDir);
  if (!subject) return undefined;
  if (subject.kind === 'error')
    return {
      kind: 'error',
      problem: {
        ...subject.problem,
        source: redact(subject.problem.source),
        message: redact(subject.problem.message),
      },
    };
  return {
    kind: 'assistant',
    client: redact(subject.client),
    title: redact(subject.title),
    description: redact(subject.description),
    ...(subject.steps ? { steps: redact(subject.steps) } : {}),
  };
}

/** Newest first, redacted BEFORE any shortening can split a secret. */
function safeProblems(extras: ReportExtras): ProblemEntry[] {
  return [...(extras.problems ?? [])].reverse().map((entry) => ({
    ...entry,
    source: safeText(entry.source, extras.homeDir),
    message: safeText(entry.message, extras.homeDir),
  }));
}

/**
 * The most entries (newest first) whose section still fits the URL with
 * no log at all: problems outrank the log tail. Undefined when not even
 * the bare heading fits — the section then stays on the clipboard.
 */
function fitProblemsToBudget(
  ctx: IssueContext,
  entries: ProblemEntry[],
  session: string,
  budget: number,
): string | undefined {
  const items = entries.map((e) => formatProblem(e, session, URL_ENTRY_CHARS));
  let best: string | undefined;
  for (let count = 0; count <= items.length; count += 1) {
    const section = problemsSection(
      items.slice(0, count),
      items.length - count,
    );
    if (issueUrlWithBody(ctx, '', section).length > budget) break;
    best = section;
  }
  return best;
}

/**
 * The pre-filled form for a text the user already reviewed (gh could not
 * publish it): as much of its head as the URL budget allows. The clipboard
 * carries it whole.
 */
export function reviewedIssueUrl(
  ctx: IssueContext,
  body: string,
): { url: string; bodyIncluded: boolean } {
  const base = `${issueUrl(ctx)}&body=`;
  const budget = maxUrlCharsFor(ctx.platform);
  const head = (length: number): string =>
    // Never half a surrogate pair: encodeURIComponent throws on one.
    body.slice(0, length).replace(/[\uD800-\uDBFF]$/u, '');
  const fits = (length: number): boolean =>
    base.length + encodeURIComponent(head(length)).length <= budget;
  let kept = 0;
  let over = body.length + 1;
  while (over - kept > 1) {
    const middle = Math.floor((kept + over) / 2);
    if (fits(middle)) kept = middle;
    else over = middle;
  }
  const text = head(kept);
  if (!text) return { url: issueUrl(ctx), bodyIncluded: false };
  return { url: base + encodeURIComponent(text), bodyIncluded: true };
}

export function prepareIssueReport(
  rawCtx: IssueContext,
  log?: string | null,
  extras?: ReportExtras,
): PreparedIssue {
  const ctx = {
    ...rawCtx,
    subject: safeSubject(rawCtx.subject, extras?.homeDir),
  };
  const title = issueTitle(ctx);
  // Both export sinks derive from the SAME redacted log — redaction runs
  // BEFORE any truncation, so no cut can split a secret open — and what
  // rides in the URL is an END of exactly what the clipboard carries.
  const safeLog = log ? redactSecrets(log, extras?.homeDir) : log;
  const clipboardTail = keepTail(
    safeLog,
    CLIPBOARD_TAIL_LINES,
    CLIPBOARD_TAIL_CHARS,
  );
  const problems = extras ? safeProblems(extras) : [];
  const session = extras?.session ?? '';
  const previousLog = extras?.previousLog
    ? keepTail(
        redactSecrets(extras.previousLog, extras.homeDir),
        PREVIOUS_TAIL_LINES,
        PREVIOUS_TAIL_CHARS,
      )
    : '';
  const clipboardText = buildIssueBody(ctx, clipboardTail, {
    ...(extras?.problems
      ? {
          problems: problemsSection(
            problems.map((e) => formatProblem(e, session)),
            0,
          ),
        }
      : {}),
    previousLogTail: previousLog,
  });
  const budget = maxUrlCharsFor(ctx.platform);
  // Nothing to shorten towards: even the environment overflows the URL.
  if (issueUrlWithBody(ctx, '').length > budget)
    return { url: issueUrl(ctx), bodyIncluded: false, clipboardText, title };
  const urlProblems = extras?.problems
    ? fitProblemsToBudget(ctx, problems, session, budget)
    : undefined;
  return {
    url: issueUrlWithBody(
      ctx,
      fitTailToBudget(ctx, clipboardTail, budget, urlProblems),
      urlProblems,
    ),
    bodyIncluded: true,
    clipboardText,
    title,
  };
}
