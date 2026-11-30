/**
 * TEST ORACLE — never change this file.
 *
 * A frozen, verbatim copy of the report redaction on origin/main (commit
 * ca13cec, src/report-issue.ts): its REDACTIONS and redactSecrets. The
 * differential test (tests/report-redaction-oracle.test.ts) checks that the
 * current redaction hides at least everything this one hid. Editing it would
 * move the baseline the test exists to hold.
 */
/**
 * Patterns a plain developer log plausibly carries. Applied ONLY at the
 * export boundary (bug report): the local app.log stays complete — it is
 * the user's own debugging record — but nothing secret rides to the
 * clipboard or into a public GitHub URL unnoticed.
 */
const REDACTIONS: [RegExp, string][] = [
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
  // URLs with userinfo: ANY scheme, not just the web ones — a service log's
  // most likely secret is a connection string (postgres://, mysql://,
  // redis://, mongodb+srv://, amqp://) carrying its own password.
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s@]+@/gi, '$1[redacted]@'],
  // key=value / key: value secrets, with optional quotes on key and/or
  // value: password=hunter2, token="x", "password":"x" (JSON), URL query
  // parameters (?token=x, &api_key=x — the ';' delimiter also covers
  // HTML-escaped &amp;) and CLI assignment (--api-key=x). The 'auth'
  // prefix also covers Authorization headers. An Authorization scheme
  // (Basic/Bearer) is consumed WITH its credential — stopping at the
  // space would redact the scheme and leave the credential behind.
  [
    /((?:^|[\s{[;,?&])["']?(?:--)?[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|password|secret|token)[a-z0-9._-]{0,12}["']?\s*[=:]+\s*)(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi,
    '$1[redacted]',
  ],
  // CLI style: --api-key VALUE — flag and value as separate words.
  [
    /(^|\s)(--[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|auth|passwd|password|secret|token)[a-z0-9._-]{0,12}\s+)(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi,
    '$1$2[redacted]',
  ],
  // Bare `key value`, the shape of a credentials file or CLI output
  // (`aws_secret_access_key wJalr…`). The value must LOOK like key
  // material — at least 20 characters of key alphabet — because a plain
  // "key word" rule would turn "token expired" into "token [redacted]"
  // and strip the log of the words that explain the failure.
  [
    /((?:^|\s)[a-z0-9._-]{0,24}(?:api[_-]?key|apikey|passwd|password|secret|token)[a-z0-9._-]{0,12}\s+)([A-Za-z0-9+/=_-]{20,})/gi,
    '$1[redacted]',
  ],
  // Any long hex run: hashes, digests, raw key material.
  [/\b[a-f0-9]{32,}\b/gi, '[redacted]'],
  // Absolute home paths (the logger opens with one): the username and the
  // filesystem layout need not travel with the report. The whitespace
  // boundary keeps URL PATHS like example.com/home/public intact.
  [/(^|\s)(\/(?:home|Users)\/[^\s/]+)/g, '$1~'],
  [/(^|\s)([A-Za-z]:\\Users\\[^\s\\]+)/g, '$1~'],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS)
    out = out.replace(pattern, replacement);
  return out;
}
