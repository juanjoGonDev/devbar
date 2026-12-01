import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/report-redaction.js';
import { multiKeyInputs } from './helpers/redaction-inputs.js';

/**
 * Thousands of generated inputs, each carrying the marker `SECRETX9` in a
 * place the redaction claims to cover: a secret-like key with every
 * separator and value shape, and URL credentials. None may let the marker
 * through. Enumerated, not random: every run checks the same inputs.
 */
const MARKER = 'SECRETX9';

/** Every key the key/value rule knows. */
const KEYS = [
  'api_key',
  'apikey',
  'api-key',
  'auth',
  'authorization',
  'passwd',
  'password',
  'secret',
  'client_secret',
  'token',
  'access_token',
  'cookie',
  'session',
  'credential',
  'credentials',
  'private_key',
  'pwd',
  'pass',
];
/** Only these count as a CLI flag followed by a separate value. */
const CLI_KEYS = new Set([
  'api_key',
  'apikey',
  'api-key',
  'auth',
  'authorization',
  'passwd',
  'password',
  'secret',
  'client_secret',
  'token',
  'access_token',
]);
/** `pwd` and `pass` count only as whole words: never after `PG`. */
const WHOLE_WORD = new Set(['pwd', 'pass']);
const PREFIXES = ['', 'DB_', 'X-', 'PG'];
const CASES = [
  (key: string) => key,
  (key: string) => key.toUpperCase(),
  (key: string) =>
    [...key].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join(''),
];

/** Unquoted value shapes: no spaces or quotes, the marker inside. */
const VALUES = [
  MARKER,
  `a${MARKER}b`,
  `ab{${MARKER}`,
  `a[${MARKER}]`,
  `a,${MARKER};x`,
  `a\\${MARKER}`,
  `u@h/${MARKER}`,
  `a}${MARKER}`,
  `{{${MARKER}}}`,
  `{[${MARKER}`,
  `{x}${MARKER}`,
  `[x]${MARKER}`,
  `${'A'.repeat(600)}${MARKER}`,
  `${MARKER}${'z'.repeat(600)}`,
];

const json = (v: string): string => v.replace(/[\\"]/g, '\\$&');
/** Each value as it would be written: bare, quoted, escaped. */
const QUOTINGS = [
  (v: string) => v,
  (v: string) => `'${v}'`,
  (v: string) => `"${json(v)}"`,
  (v: string) => `"a\\"${json(v)}"`,
];

/** key + value, as logs and configs write them. */
const TEMPLATES: Array<(k: string, v: string) => string> = [
  (k, v) => `${k}=${v}`,
  (k, v) => `${k}: ${v}`,
  (k, v) => `${k} = ${v}`,
  (k, v) => `${k}='${v.replace(/'/g, '')}'`,
  (k, v) => `{"${k}":"${json(v)}"}`,
  (k, v) => `{\\"${k}\\":\\"${json(json(v))}\\"}`,
  (k, v) => `--${k}=${v}`,
];

const CONTEXTS = [
  (s: string) => s,
  (s: string) => `[api] ${s} next`,
  (s: string) => `GET /x?a=1&${s}`,
];

function keyValueInputs(): string[] {
  const inputs: string[] = [];
  let n = 0;
  for (const base of KEYS)
    for (const value of VALUES)
      for (const [t, template] of TEMPLATES.entries()) {
        n += 1;
        const prefix = WHOLE_WORD.has(base)
          ? (['', 'DB_', 'X-'][n % 3] ?? '')
          : (PREFIXES[n % PREFIXES.length] ?? '');
        const key = (CASES[n % CASES.length] ?? String)(prefix + base);
        const context = CONTEXTS[(n + t) % CONTEXTS.length] ?? String;
        // Quoting applies to the bare separators; the JSON ones quote.
        if (t < 3)
          for (const quote of QUOTINGS)
            inputs.push(context(template(key, quote(value))));
        else inputs.push(context(template(key, value)));
        // A flag is a word of a command line, not part of a URL query.
        if (CLI_KEYS.has(base))
          inputs.push(`run --${key} ${value}`, `--${key} "${json(value)}"`);
      }
  return inputs;
}

const SCHEMES = ['postgres', 'mongodb+srv', 'redis', 'amqp', 'https', 'x.y-z'];
const USERS = ['', 'user', 'u.s-er'];
const PASSWORDS = [
  MARKER,
  `p@ss${MARKER}`,
  `a/b${MARKER}`,
  `a@b/c${MARKER}`,
  `${'A'.repeat(300)}${MARKER}`,
  `${'A'.repeat(300)}@${MARKER}`,
  `p@${'A'.repeat(300)}${MARKER}`,
];
const URL_BEFORE = ['', '\x1b[32m', '1', '.', 'url=', 'conectando a '];

function urlInputs(): string[] {
  const inputs: string[] = [];
  for (const scheme of SCHEMES)
    for (const user of USERS)
      for (const password of PASSWORDS)
        for (const before of URL_BEFORE)
          inputs.push(`${before}${scheme}://${user}:${password}@db:5432/app`);
  return inputs;
}

describe('src/report-redaction.ts — redaction property', () => {
  it('never lets a marked secret through', () => {
    const inputs = [...keyValueInputs(), ...urlInputs(), ...multiKeyInputs()];
    expect(inputs.length).toBeGreaterThan(10_000);
    const leaks = inputs.filter((input) =>
      redactSecrets(input).includes(MARKER),
    );
    expect(leaks.slice(0, 20)).toEqual([]);
  });
});
