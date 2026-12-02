import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildIssueBody, type ReportSubject } from '../src/report-issue.js';
import { problemsSection } from '../src/report-problems.js';

const FORM = '.github/ISSUE_TEMPLATE/bug_report.yml';

/** The headings GitHub renders for each form field, in order. */
function formHeadings(yaml: string): string[] {
  return [...yaml.matchAll(/^\s+label:\s*(.+)$/gm)].map(
    (match) => `### ${(match[1] ?? '').trim().replace(/^"(.*)"$/, '$1')}`,
  );
}

const ctx = {
  version: '1.0.0',
  platform: 'linux',
  arch: 'x64',
  electron: '45.0.0',
  node: '24.0.0',
  osRelease: '6.0',
};

const SUBJECTS: readonly (readonly [string, ReportSubject | undefined])[] = [
  ['a person', undefined],
  [
    'an error DevBar detected',
    {
      kind: 'error',
      problem: {
        ts: '2026-12-02T10:00:00.000Z',
        level: 'error',
        source: 'main',
        message: 'boom',
        count: 1,
        session: 'S1',
      },
    },
  ],
  [
    'an assistant',
    {
      kind: 'assistant',
      client: 'Claude Code',
      title: 't',
      description: 'd',
      steps: 's',
    },
  ],
];

describe('.github/ISSUE_TEMPLATE/bug_report.yml', () => {
  it.each(SUBJECTS)(
    'asks for the same sections, in the same order, as the report of %s',
    (_who, subject) => {
      const body = buildIssueBody({ ...ctx, subject }, 'log', {
        problems: problemsSection(['[x] [error] boom'], 0),
        previousLogTail: 'old',
      });
      expect(formHeadings(fs.readFileSync(FORM, 'utf8'))).toEqual(
        body.match(/^### .+$/gm),
      );
    },
  );

  it('keeps blank issues, which DevBar pre-fills through the URL', () => {
    const config = fs.readFileSync('.github/ISSUE_TEMPLATE/config.yml', 'utf8');
    expect(config).toMatch(/^blank_issues_enabled:\s*true$/m);
  });
});
