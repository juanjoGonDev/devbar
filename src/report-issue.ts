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

interface IssueContext {
  version: string;
  platform: string;
  arch: string;
  electron: string;
  node: string;
  osRelease: string;
}

export function issueTitle(ctx: IssueContext): string {
  return `Reporte de fallo — DevBar ${ctx.version} (${ctx.platform}-${ctx.arch})`;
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

function fencedLog(heading: string, text: string): string[] {
  // The log can itself carry ``` runs (it may quote markdown): the fence
  // must be strictly longer than any of them, or GitHub would render the
  // rest as Markdown.
  const fence = fenceFor(text);
  return ['', heading, '', `${fence}text`, text, fence];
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
    '### ¿Qué ha pasado?',
    '',
    '(describe el problema)',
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
}

/**
 * Patterns a plain developer log plausibly carries. Applied ONLY at the
 * export boundary (bug report): the local app.log stays complete — it is
 * the user's own debugging record — but nothing secret rides to the
 * clipboard or into a public GitHub URL unnoticed.
 */
/** What may sit right before a home path in a log line. */
const HOME_BOUNDARY = `[\\s"'(=\\[,:/\`<|;?\\\\]`;
/**
 * A user-name segment: a few space-separated words right before the next
 * separator (a name like «Juan Pérez» or «Juan (Work)»; an 8.3 short name
 * like JUANPE~1 too), or else up to a space, quote or paren. An apostrophe
 * inside a word (o'brien) is part of it; one around the path is not.
 */
const WORD = `[^\\s\\\\/"']+(?:'[^\\s\\\\/"']+)*`;
const BARE_WORD = `[^\\s\\\\/"'()]+(?:'[^\\s\\\\/"'()]+)*`;
const HOME_USER = `(?:${WORD}(?: ${WORD}){0,3}(?=[\\\\/])|${BARE_WORD})`;

/**
 * key=value / key: value secrets, with optional quotes on key and/or value:
 * password=hunter2, token="x", "password":"x" (JSON), URL query parameters
 * (?token=x, &api_key=x — the ';' delimiter also covers HTML-escaped &amp;)
 * and CLI assignment (--api-key=x). The 'auth' prefix also covers
 * Authorization headers. An Authorization scheme (Basic/Bearer) is consumed
 * WITH its credential — stopping at the space would redact the scheme and
 * leave the credential behind.
 *
 * origin/main's rule, verbatim; see `redactCredentials`.
 */
const MAIN_KEY_VALUE =
  /((?:^|[\s{[;,?&])["']?(?:--)?[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|password|secret|token)[a-z0-9._-]{0,12}["']?\s*[=:]+\s*)(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi;

/**
 * More keys (cookie, session, credentials, private_key, passphrase, Azure's
 * AccountKey and SharedAccessKey; pwd, pass and a SAS `sig` only as whole
 * words: MYSQL_PWD, never passenger, bypass or design) and more shapes:
 * escaped JSON (`{\\"password\\":\\"x\\"}`, an escaped quote inside too), a
 * `#access_token=` fragment, Ruby's `=>` (`:password => "x"`), a scheme of
 * `token`, a value in a list (`"authorization":["Bearer x"]`), a whole
 * object or list (`"token": {"value": "x"}`, bounded, on one line), or a
 * quote cut off by the end of the line. An unquoted value may hold braces
 * (`Kx{9fQ2z`, `{{x}}`) but not open a JSON one (`{"`), and never takes the
 * `,` `;` `&` or `},{` that starts the next pair
 * (`"session":null,"token":"x"`), nor a line break after its separator
 * (a YAML parent's child is the next match's). A placeholder an earlier rule
 * left (`[redacted]`, `[clave de Stripe]`) is done.
 */
const KEY_VALUE =
  /((?:^|[\s{[;,?&#\\])(?:\\?["']|:)?(?:--)?(?:[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|passphrase|password|secret|token|cookie|session|credentials?|private[_-]?key|account[_-]?key|sharedaccesskey)[a-z0-9._-]{0,12}|(?:[a-z0-9.-]{0,24}[_-])?(?:pwd|pass|sig))(?:\\?["'])?[ \t]*(?:=>|[=:]+)[ \t]*(?!\[(?:redacted|JWT|(?:token|clave|webhook)(?: de)? [a-z ]{2,20})\])(?:\[\s*)?)(?:(?:Bearer|Basic|token)\s+)?(?:\{[^{}\n]{0,512}\}(?=[\s,;&}\]"']|$)|\[[^[\]\n]{0,512}\](?=[\s,;&}\]"']|$)|\\"(?:\\\\\\"|[^"\\]|\\[^"])*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|"[^"]*"|'[^']*'|(?![{[]\s*\\?["'])(?:[^\s'",;&}\]]|[}\]](?![,;&\s]*[{[])|[,;&](?!\s*(?:\\?["'{[]|[a-z0-9._$-]+\s*(?:=>|[=:]))))+|"[^"\n]*|'[^'\n]*)/gi;

/**
 * URLs with userinfo: ANY scheme, not just the web ones — a service log's
 * most likely secret is a connection string (postgres://, mysql://,
 * redis://, mongodb+srv://, amqp://) carrying its own password. The user
 * may be empty (`redis://:pw@`) or long, and the password hold a `/`
 * (`u:ab/cd@db`) or `@`s (`user:p@ss@db`: up to the last one). A port
 * followed by a path with an `@` (`host:8080/x@y`) is over-redacted: safer
 * than leaving a password behind. A scheme starts only where no letter
 * precedes it — so after a digit, a dot or an ANSI colour code
 * (`\x1b[32mpostgres://`) too — and is bounded, as is each part of the
 * password, the user only by its own separators: a long run of letters or
 * `a://:` repeats must not make the scan quadratic.
 */
const USERINFO =
  /(?<![a-z])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@:]*:(?:[^\s@]{0,256}@)*[^\s@]{0,256}(?=@)/gi;

/**
 * A password too long for the bounds above, `@`s and all: it goes up to
 * its last `@` (or, without one, host included) rather than staying. First:
 * the rule above would take only the part before a long run. At most 8
 * short `@` parts before the long one: unbounded, every URL start would
 * scan to the end of the line.
 */
const LONG_USERINFO =
  /(?<![a-z])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@:]*:(?:[^\s@]{0,256}@){0,8}[^\s@]{257,}(?:(?:@[^\s@]*)*(?=@))?/gi;

/**
 * origin/main's userinfo rule, `([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s@]+@`,
 * made linear: its scheme tried only from the start of a run of scheme
 * characters (the leftmost start it took too), and its password bounded —
 * one longer is LONG_USERINFO's, which hides more.
 */
const MAIN_USERINFO =
  /((?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s@]{1,256}(?=@)/gi;

/**
 * A Cookie / Set-Cookie header is credentials from end to end: every
 * `name=value;` pair in it, not just the first a key=value rule takes.
 */
const COOKIE_HEADER = /(\b(?:set-)?cookie\s*[:=]\s*)[^\n]*/gi;

/**
 * CLI style: --api-key VALUE — flag and value as separate words.
 * origin/main's rule, verbatim.
 */
const MAIN_CLI_FLAG =
  /(^|\s)(--[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|password|secret|token)[a-z0-9._-]{0,12}\s+)(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi;

/**
 * The same flag, but a value an earlier rule already replaced
 * (`[clave de Stripe]`) goes whole, not its first word; any other bracket is
 * part of the value (`[a]SECRET`). `--token = x` is a key=value rule's.
 */
const CLI_FLAG =
  /(^|\s)(--[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|password|secret|token)[a-z0-9._-]{0,12}\s+)(?![=:])(?:(?:Bearer|Basic)\s+)?(?:\[(?:redacted|JWT|(?:token|clave|webhook)(?: de)? [a-z ]{2,20})\](?=[\s,;}\]"']|$)|"[^"]*"|'[^']*'|[^\s'"]+)/gi;

/**
 * Bare `key value`, the shape of a credentials file or CLI output
 * (`aws_secret_access_key wJalr…`). The value must LOOK like key material —
 * at least 20 characters of key alphabet — because a plain "key word" rule
 * would turn "token expired" into "token [redacted]" and strip the log of
 * the words that explain the failure. origin/main's rule, verbatim.
 */
const BARE_KEY_VALUE =
  /((?:^|\s)[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|passwd|password|secret|token)[a-z0-9._-]{0,12}\s+)([A-Za-z0-9+/=_-]{20,})/gi;

/** A rule of `redactCredentials`, and how many leading groups it keeps. */
type ValueRule = readonly [RegExp, number];

/** origin/main's, in its order: each ran on what the last left. */
const MAIN_VALUE_RULES: readonly ValueRule[] = [
  [MAIN_USERINFO, 1],
  [MAIN_KEY_VALUE, 1],
  [MAIN_CLI_FLAG, 2],
  [BARE_KEY_VALUE, 1],
];
const VALUE_RULES: readonly ValueRule[] = [
  [LONG_USERINFO, 1],
  [USERINFO, 1],
  [KEY_VALUE, 1],
  [COOKIE_HEADER, 1],
  [CLI_FLAG, 2],
  [BARE_KEY_VALUE, 1],
];

/**
 * Which characters of `text` the rules, run in order (each over what the
 * last left, a match's value — what follows the groups it keeps — becoming
 * `[redacted]`), hide in the end.
 */
function hiddenBy(rules: readonly ValueRule[], text: string): Uint8Array {
  const placeholder = '[redacted]';
  let current = text;
  // Where each UTF-16 unit of `current` came from in `text`; -1: a
  // placeholder's.
  let from = new Int32Array(text.length);
  for (let index = 0; index < text.length; index += 1) from[index] = index;
  for (const [rule, kept] of rules) {
    const cuts: Array<[number, number]> = [];
    let size = current.length;
    for (const match of current.matchAll(rule)) {
      let start = match.index;
      for (let group = 1; group <= kept; group += 1)
        start += match[group]?.length ?? 0;
      const end = match.index + match[0].length;
      if (end <= start) continue;
      cuts.push([start, end]);
      size += placeholder.length - (end - start);
    }
    if (cuts.length === 0) continue; // the usual case: nothing to rebuild
    let next = '';
    const nextFrom = new Int32Array(size);
    let at = 0;
    let written = 0;
    for (const [start, end] of cuts) {
      next += `${current.slice(at, start)}${placeholder}`;
      nextFrom.set(from.subarray(at, start), written);
      written += start - at;
      nextFrom.fill(-1, written, written + placeholder.length);
      written += placeholder.length;
      at = end;
    }
    next += current.slice(at);
    nextFrom.set(from.subarray(at), written);
    current = next;
    from = nextFrom;
  }
  const hidden = new Uint8Array(text.length).fill(1);
  for (const index of from) if (index >= 0) hidden[index] = 0;
  return hidden;
}

/**
 * Credentials in URLs, key=value pairs, Cookie headers and CLI flags.
 * origin/main's rules and this branch's each run in their own order over
 * the SAME text, and what either hides is hidden: one `[redacted]` per run
 * of hidden characters. Run after one another, one rule's placeholder could
 * take the boundary or the key another needs; this way none undoes another.
 *
 * What that proves, by construction: on this text, whatever origin/main's
 * key=value, CLI and bare-key rules (verbatim) hid stays hidden, and its
 * userinfo rule's too up to a 256-character password (MAIN_USERINFO; a
 * longer one is LONG_USERINFO's). What runs before this step (vendor
 * tokens, a superset of origin/main's) and after it (hex runs, home paths)
 * is only checked, by tests/report-redaction-oracle.test.ts.
 */
function redactCredentials(text: string): string {
  const main = hiddenBy(MAIN_VALUE_RULES, text);
  const ours = hiddenBy(VALUE_RULES, text);
  const hidden = (index: number): boolean => !!(main[index] || ours[index]);
  let out = '';
  let index = 0;
  while (index < text.length) {
    const shown = index;
    while (index < text.length && !hidden(index)) index += 1;
    out += text.slice(shown, index);
    if (index === text.length) break;
    out += '[redacted]';
    while (index < text.length && hidden(index)) index += 1;
  }
  return out;
}

/** A rule and its replacement, or a whole step of its own. */
type Redaction = [RegExp, string] | ((text: string) => string);

const REDACTIONS: Redaction[] = [
  // GitHub tokens: classic ghp_/gho_/ghu_/ghs_/ghr_ and fine-grained.
  [
    /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g,
    '[token de GitHub]',
  ],
  // AWS access key ids.
  [/AKIA[0-9A-Z]{16}/g, '[clave AWS]'],
  // JWTs: three base64url segments.
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[JWT]'],
  // Authorization: Bearer …
  [/[Bb]earer\s+[A-Za-z0-9._~+/=-]{16,}/g, 'Bearer [redacted]'],
  // PEM private keys: the body is the key itself, so the whole block goes.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    '[clave privada]',
  ],
  // A DECAPITATED key: the report reads the last 64 KiB of app.log and
  // drops the torn first line, which is exactly the BEGIN the rule above
  // needs — leaving the base64 body, which escapes every other rule here
  // (mixed case, with + / =). Applied after the paired rule, so any END
  // still standing proves its key is above it: everything up to it goes.
  [/^[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/, '[clave privada]'],
  // Vendor tokens that carry their own prefix and need no key name beside
  // them: Slack, npm, Google, Stripe.
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, '[token de Slack]'],
  [/\bnpm_[A-Za-z0-9]{20,}/g, '[token de npm]'],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, '[clave de Google]'],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g, '[clave de Stripe]'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, '[token de GitLab]'],
  // Webhook URLs are credentials whole: whoever has one can post.
  [
    /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g,
    '[webhook de Slack]',
  ],
  [
    /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/[A-Za-z0-9/_-]+/g,
    '[webhook de Discord]',
  ],
  // OpenAI / Anthropic style API keys: sk-…, sk-proj-…, sk-ant-….
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, '[clave de API]'],
  // Credentials in URLs, key=value pairs, Cookie headers and CLI flags:
  // see `redactCredentials`.
  redactCredentials,
  // camelCase `…Pass` keys (smtpPass, dbPassword): case-sensitive, so
  // `bypass` or `compass` stay.
  [
    /((?:^|[\s{[;,?&])["']?[a-z][a-zA-Z0-9]{0,24}Pass(?:word)?["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s'",;&]+)/g,
    '$1[redacted]',
  ],
  // PowerShell: $env:API_TOKEN = "x".
  [
    /(\$env:[a-z0-9_]{0,32}(?:token|secret|passw(?:or)?d|pwd|pass|key)[a-z0-9_]{0,16}\s*=\s*)(?:"[^"]*"|'[^']*'|\S+)/gi,
    '$1[redacted]',
  ],
  // Any long hex run: hashes, digests, raw key material.
  [/\b[a-f0-9]{32,}\b/gi, '[redacted]'],
  // Absolute home paths (the logger opens with one): the username and the
  // filesystem layout need not travel with the report. The boundary (start,
  // space, a quote or backtick, `(`, `=`, `[`, `,`, `:`, `/`, `<`, `|`, `;`,
  // `?` or `\`) keeps URL PATHS like example.com/home/public intact (a host
  // name, not a boundary, precedes them); the user name may hold spaces when a
  // separator follows it, and Windows paths may use either separator — or a
  // run of them, as JSON escapes a backslash.
  [
    new RegExp(
      `(^|${HOME_BOUNDARY})[A-Za-z]:[\\\\/]+Users[\\\\/]+${HOME_USER}`,
      'g',
    ),
    '$1~',
  ],
  // After the Windows rule: `C:/Users/x` is a drive path, not a POSIX one.
  [new RegExp(`(^|${HOME_BOUNDARY})/(?:home|Users)/${HOME_USER}`, 'g'), '$1~'],
];

/**
 * `home` (the machine's own home dir) wherever it appears, as written, with
 * the other separator or with doubled ones (JSON) — case-insensitively for
 * a Windows drive path. Only whole: home `/Users/jo` leaves `/Users/john`
 * to the generic rules instead of turning it into `~hn`.
 */
function redactHome(text: string, home: string | undefined): string {
  if (!home || home.length < 3) return text;
  const pattern = home
    .replace(/[\\/]+$/u, '')
    .split(/[\\/]+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('[\\\\/]+');
  const flags = /^[A-Za-z]:/u.test(home) ? 'giu' : 'gu';
  // A run of separators is matched from its start only: tried from every
  // slash of a long `/////` run, the match would be quadratic.
  const start = pattern.startsWith('[\\\\/]+') ? '(?<![\\\\/])' : '';
  return text.replace(
    new RegExp(`${start}${pattern}(?![\\p{L}\\p{N}._-])`, flags),
    '~',
  );
}

/** Home paths and known secret shapes out of a text about to leave. */
export function redactSecrets(text: string, home?: string): string {
  let out = redactHome(text, home);
  for (const step of REDACTIONS)
    out =
      typeof step === 'function' ? step(out) : out.replace(step[0], step[1]);
  return out;
}

/** Newest first, redacted BEFORE any shortening can split a secret. */
function safeProblems(extras: ReportExtras): ProblemEntry[] {
  return [...(extras.problems ?? [])].reverse().map((entry) => ({
    ...entry,
    source: redactSecrets(entry.source, extras.homeDir),
    message: redactSecrets(entry.message, extras.homeDir),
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
  ctx: IssueContext,
  log?: string | null,
  extras?: ReportExtras,
): PreparedIssue {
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
    return { url: issueUrl(ctx), bodyIncluded: false, clipboardText };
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
  };
}
