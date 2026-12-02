import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildIssueBody } from '../src/report-issue.js';

const FORM = '.github/ISSUE_TEMPLATE/bug_report.yml';

/** The headings GitHub renders for each form field, in order. */
function formHeadings(yaml: string): string[] {
  return [...yaml.matchAll(/^\s+label:\s*(.+)$/gm)].map(
    (match) => `### ${(match[1] ?? '').trim().replace(/^"(.*)"$/, '$1')}`,
  );
}

describe('.github/ISSUE_TEMPLATE/bug_report.yml', () => {
  it("asks for the same sections, in the same order, as DevBar's report", () => {
    const body = buildIssueBody(
      {
        version: '1.0.0',
        platform: 'linux',
        arch: 'x64',
        electron: '45.0.0',
        node: '24.0.0',
        osRelease: '6.0',
      },
      'log',
      { problems: '### Errores y avisos recientes', previousLogTail: 'old' },
    );
    const reportHeadings = body.match(/^### .+$/gm);
    expect(formHeadings(fs.readFileSync(FORM, 'utf8'))).toEqual(reportHeadings);
  });

  it('keeps blank issues, which DevBar pre-fills through the URL', () => {
    const config = fs.readFileSync('.github/ISSUE_TEMPLATE/config.yml', 'utf8');
    expect(config).toMatch(/^blank_issues_enabled:\s*true$/m);
  });
});
