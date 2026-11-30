import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/report-issue.js';
import { redactSecrets as redactOnMain } from './fixtures/report-redaction-main.js';
import { MARKER, multiKeyInputs } from './helpers/redaction-inputs.js';

/**
 * Differential: whatever origin/main's redaction (the frozen oracle) hid,
 * the current one hides too. Rules added since may only redact more.
 */
describe('src/report-issue.ts — redaction against origin/main', () => {
  it('hides every marker origin/main hid', () => {
    const inputs = multiKeyInputs();
    expect(inputs.length).toBeGreaterThan(5_000);
    const regressions = inputs.filter(
      (input) =>
        !redactOnMain(input).includes(MARKER) &&
        redactSecrets(input).includes(MARKER),
    );
    expect(regressions.slice(0, 20)).toEqual([]);
  });
});
