/**
 * Generated report-redaction inputs shared by the property and oracle
 * tests: two `key value` pairs in a row, the second one holding `MARKER`.
 * Enumerated, never random: every run checks the same inputs.
 */
export const MARKER = 'SECRETX9';

/** Keys a secret sits under, origin/main's and this branch's. */
const SECRET_KEYS = [
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'passwd',
  'password',
  'secret',
  'token',
  'access_token',
  'cookie',
  'session',
  'credentials',
  'private_key',
  'pwd',
  'pass',
];

/** Keys whose value is nothing secret. */
const PLAIN_KEYS = ['name', 'user', 'id', 'mode', 'page'];

/** What the first pair may hold. */
const FIRST_VALUES = ['null', 'true', '42', '[]', '{}', '"x"', "'x'", 'abc'];

const SEPARATORS = [',', ';', '&', '\n', ', '];

/** Two pairs, as JSON, a query string and a YAML-ish list write them. */
const PAIRS: Array<
  (k1: string, v1: string, sep: string, k2: string) => string
> = [
  (k1, v1, sep, k2) => `{"${k1}":${v1}${sep}"${k2}":"${MARKER}"}`,
  (k1, v1, sep, k2) => `${k1}=${v1}${sep}${k2}=${MARKER}`,
  (k1, v1, sep, k2) => `${k1}: ${v1}${sep}${k2}: ${MARKER}`,
];

export function multiKeyInputs(): string[] {
  const inputs: string[] = [];
  let n = 0;
  for (const k1 of [...SECRET_KEYS, ...PLAIN_KEYS])
    for (const v1 of FIRST_VALUES)
      for (const sep of SEPARATORS)
        for (const pair of PAIRS) {
          // Three second keys per combination, rotating through all of them.
          for (let i = 0; i < 3; i += 1) {
            n += 1;
            const k2 = SECRET_KEYS[n % SECRET_KEYS.length] ?? 'token';
            inputs.push(pair(k1, v1, sep, k2));
          }
        }
  return inputs;
}

/** mulberry32: a tiny seeded generator, so every run fuzzes the same lines. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FUZZ_KEYS = [
  ...SECRET_KEYS,
  ...PLAIN_KEYS,
  'DB_PASSWORD',
  'GITHUB_TOKEN',
  'X-Api-Key',
  'client_secret',
  'passphrase',
  'AccountKey',
  'sig',
  'smtpPass',
];
const FUZZ_SEPARATORS = [
  '=',
  ':',
  ': ',
  '=>',
  ' => ',
  ' = ',
  '":"',
  '\\":\\"',
  "='",
  '="',
];
const FUZZ_VALUES = [
  MARKER,
  `"${MARKER}"`,
  `'${MARKER}'`,
  `\\"${MARKER}\\"`,
  `a${MARKER}b`,
  `{${MARKER}}`,
  `[${MARKER}]`,
  `Bearer ${MARKER}`,
  'null',
  'true',
  '42',
  '[]',
  '{}',
  '""',
  'abc',
];
const FUZZ_STRUCTURE = [
  '},{',
  '],[',
  '}{',
  '|',
  ',',
  ';',
  '&',
  ' ',
  '\n',
  '\n  ',
  '\n    ',
  '{',
  '}',
  '[',
  ']',
  '"',
  "'",
  '?',
  '#',
];
const FUZZ_SCHEMES = ['postgres', 'mysql', 'redis', 'https', 'mongodb+srv'];

/** One atom of a fuzzed line: a pair, a URL, a flag, a home path or glue. */
function fuzzAtom(pick: <T>(list: readonly T[]) => T, random: () => number) {
  const kind = random();
  if (kind < 0.45)
    return `${pick(FUZZ_KEYS)}${pick(FUZZ_SEPARATORS)}${pick(FUZZ_VALUES)}`;
  if (kind < 0.6) {
    const user = pick(['', 'u', 'user', 'a'.repeat(140), `${MARKER}`]);
    const password = pick([
      MARKER,
      `p@${MARKER}`,
      `a/b${MARKER}`,
      `a:b${MARKER}`,
      `${'x'.repeat(300)}${MARKER}`,
    ]);
    const before = pick(['', '\x1b[32m', '1', ' ', '=']);
    return `${before}${pick(FUZZ_SCHEMES)}://${user}:${password}@${pick(['h', 'db:5432/x', 'h/p@q'])}`;
  }
  if (kind < 0.72)
    return pick([
      `--${pick(FUZZ_KEYS)} ${pick(FUZZ_VALUES)}`,
      `--${pick(FUZZ_KEYS)}=${pick(FUZZ_VALUES)}`,
    ]);
  if (kind < 0.8)
    return pick([
      `/home/${MARKER}/x`,
      `/Users/${MARKER}/x`,
      `C:\\Users\\${MARKER}\\x`,
      // Parens and quotes inside a user name.
      ` /Users/jo"${MARKER}/x`,
      ` /home/"${MARKER}"/x`,
      ` /Users/'${MARKER}/x`,
      ` C:\\Users\\${MARKER}(Work)\\x`,
      ` /home/a(${MARKER})/x`,
      `${pick(FUZZ_KEYS)}:`,
    ]);
  return pick(FUZZ_STRUCTURE);
}

/**
 * `count` lines of 1 to 6 random atoms (keys, separators, values, glue,
 * URLs, CLI flags, home paths), from a fixed seed: deterministic.
 */
export function fuzzInputs(count: number, seed = 0x5eed): string[] {
  const random = seeded(seed);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(random() * list.length)];
  const inputs: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const atoms = 1 + Math.floor(random() * 6);
    let line = '';
    for (let j = 0; j < atoms; j += 1) line += fuzzAtom(pick, random);
    inputs.push(line);
  }
  return inputs;
}
