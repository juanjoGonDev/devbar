import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/report-redaction.js';
import { redactSecrets as redactOnMain } from './fixtures/report-redaction-main.js';
import {
  MARKER,
  fuzzInputs,
  multiKeyInputs,
} from './helpers/redaction-inputs.js';

/**
 * Differential: whatever origin/main's redaction (the frozen oracle) hid,
 * the current one hides too — over listed two-key lines and 200k seeded
 * random ones mixing every rule family (key=value, URL userinfo, CLI
 * flags, home paths). src/report-redaction.ts proves part of it by
 * construction (`redactCredentials`); this checks all of it.
 */
describe('src/report-redaction.ts — redaction against origin/main', () => {
  it('hides every marker origin/main hid', { timeout: 60_000 }, () => {
    const inputs = [
      ...multiKeyInputs(),
      // The listed lines above, then 200k random ones of every rule family.
      ...fuzzInputs(200_000),
      // What earlier rounds found.
      '{"session":true},{"api_key":"SECRETX9"}',
      'credentials:\n  password: SECRETX9',
      `mysql://${'u'.repeat(200)}:SECRETX9@h`,
    ];
    const regressions = inputs.filter(
      (input) =>
        !redactOnMain(input).includes(MARKER) &&
        redactSecrets(input).includes(MARKER),
    );
    expect(regressions.slice(0, 40)).toEqual([]);
  });
});
