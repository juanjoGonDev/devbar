/**
 * What a bug report must not carry out of the machine: secrets and home
 * paths, redacted from the text at the export boundary (src/report-issue.ts).
 */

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
 * origin/main's rule, verbatim; see `redactLeaks`.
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

/**
 * camelCase `…Pass` keys (smtpPass, dbPassword): case-sensitive, so
 * `bypass` or `compass` stay.
 */
const CAMEL_PASS =
  /((?:^|[\s{[;,?&])["']?[a-z][a-zA-Z0-9]{0,24}Pass(?:word)?["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s'",;&]+)/g;

/** PowerShell: $env:API_TOKEN = "x". */
const ENV_SECRET =
  /(\$env:[a-z0-9_]{0,32}(?:token|secret|passw(?:or)?d|pwd|pass|key)[a-z0-9_]{0,16}\s*=\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;

/** Any long hex run: hashes, digests, raw key material. origin/main's. */
const HEX_RUN = /\b[a-f0-9]{32,}\b/gi;

/**
 * Absolute home paths (the logger opens with one): the username and the
 * filesystem layout need not travel with the report. The boundary (start,
 * space, a quote or backtick, `(`, `=`, `[`, `,`, `:`, `/`, `<`, `|`, `;`,
 * `?` or `\`) keeps URL PATHS like example.com/home/public intact (a host
 * name, not a boundary, precedes them); the user name may hold spaces when a
 * separator follows it, and Windows paths may use either separator — or a
 * run of them, as JSON escapes a backslash. The POSIX rule runs after the
 * Windows one: `C:/Users/x` is a drive path, not a POSIX one.
 */
const WINDOWS_HOME = new RegExp(
  `(^|${HOME_BOUNDARY})[A-Za-z]:[\\\\/]+Users[\\\\/]+${HOME_USER}`,
  'g',
);
const POSIX_HOME = new RegExp(
  `(^|${HOME_BOUNDARY})/(?:home|Users)/${HOME_USER}`,
  'g',
);

/**
 * A rule of `redactLeaks`: how many leading groups it keeps, and what
 * replaces the rest — `[redacted]`, or `~` for a home path.
 */
type LeakRule = readonly [RegExp, number, '[redacted]' | '~'];
const R = '[redacted]';

/** origin/main's, verbatim but for MAIN_USERINFO, in its order. */
const MAIN_LEAK_RULES: readonly LeakRule[] = [
  [MAIN_USERINFO, 1, R],
  [MAIN_KEY_VALUE, 1, R],
  [MAIN_CLI_FLAG, 2, R],
  [BARE_KEY_VALUE, 1, R],
  [HEX_RUN, 0, R],
  [/(^|\s)(\/(?:home|Users)\/[^\s/]+)/g, 1, '~'],
  [/(^|\s)([A-Za-z]:\\Users\\[^\s\\]+)/g, 1, '~'],
];
const LEAK_RULES: readonly LeakRule[] = [
  [LONG_USERINFO, 1, R],
  [USERINFO, 1, R],
  [KEY_VALUE, 1, R],
  [COOKIE_HEADER, 1, R],
  [CLI_FLAG, 2, R],
  [BARE_KEY_VALUE, 1, R],
  [CAMEL_PASS, 1, R],
  [ENV_SECRET, 1, R],
  [HEX_RUN, 0, R],
  [WINDOWS_HOME, 1, '~'],
  [POSIX_HOME, 1, '~'],
];

/** What hid a character: nothing, a home-path rule, or any other. */
const SHOWN = 0;
const AS_HOME = 1;
const AS_SECRET = 2;

/**
 * What hid each character of `text` once the rules ran in order, each over
 * what the last left (a match's value — what follows the groups it keeps —
 * becoming its placeholder).
 */
function hiddenBy(rules: readonly LeakRule[], text: string): Uint8Array {
  const hidden = new Uint8Array(text.length);
  let current = text;
  // Where each UTF-16 unit of `current` came from in `text`; -1: a
  // placeholder's.
  let from = new Int32Array(text.length);
  for (let index = 0; index < text.length; index += 1) from[index] = index;
  for (const [rule, kept, placeholder] of rules) {
    const kind = placeholder === '~' ? AS_HOME : AS_SECRET;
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
      for (let index = start; index < end; index += 1) {
        const original = from[index] ?? -1;
        if (original >= 0) hidden[original] = kind;
      }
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
  return hidden;
}

/**
 * Credentials (URLs, key=value pairs, Cookie headers, CLI flags), long hex
 * runs and home paths. origin/main's rules and this branch's each run in
 * their own order over the SAME text, and what either hides is hidden: one
 * placeholder per run of hidden characters, `~` where only home-path rules
 * hid them. Run after one another, one rule's placeholder could take the
 * boundary, the key or the path another needs; this way none undoes
 * another.
 *
 * What that proves, by construction: whatever origin/main's key=value,
 * CLI, bare-key, hex and home-path rules (verbatim) hid in this text stays
 * hidden, and its userinfo rule's too up to a 256-character password
 * (MAIN_USERINFO; a longer one is LONG_USERINFO's). The vendor-token rules
 * before this step (a superset of origin/main's) are only checked, by
 * tests/report-redaction-oracle.test.ts.
 */
function redactLeaks(text: string): string {
  const main = hiddenBy(MAIN_LEAK_RULES, text);
  const ours = hiddenBy(LEAK_RULES, text);
  const kindAt = (index: number): number =>
    Math.max(main[index] ?? SHOWN, ours[index] ?? SHOWN);
  let out = '';
  let index = 0;
  while (index < text.length) {
    const kind = kindAt(index);
    const start = index;
    while (index < text.length && kindAt(index) === kind) index += 1;
    out +=
      kind === SHOWN
        ? text.slice(start, index)
        : kind === AS_HOME
          ? '~'
          : '[redacted]';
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
  // Credentials, hex runs and home paths: see `redactLeaks`.
  redactLeaks,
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
