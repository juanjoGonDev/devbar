/**
 * Generated report-redaction inputs shared by the property and oracle
 * tests: two `key value` pairs in a row, the second one holding `MARKER`.
 * Enumerated, never random: every run checks the same inputs.
 */
export const MARKER = 'SECRETX9';

/** Keys a secret sits under, origin/main's and this branch's. */
export const SECRET_KEYS = [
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
