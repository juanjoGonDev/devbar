import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const { copied } = vi.hoisted(() => ({ copied: [] as string[] }));

vi.mock('electron', () => {
  const app = { getVersion: () => '1.2.3' };
  const clipboard = {
    writeText: (text: string) => {
      copied.push(text);
    },
  };
  return { app, clipboard, default: { app, clipboard } };
});

import { createReportHost } from '../src/main/report-host.js';

const missingLog = path.join(os.tmpdir(), 'devbar-report-host-none', 'app.log');

describe('src/main/report-host.ts', () => {
  describe('reportIssue', () => {
    it('keeps a lone surrogate in the reviewed text from breaking the form, and a pair whole', async () => {
      copied.length = 0;
      const host = createReportHost(() => missingLog);

      const result = await host.reportIssue(false, 'bad\uD800 x \u{1F600}', {
        title: 'title \uDC00 \u{1F600}',
      });

      expect(result.bodyIncluded).toBe(true);
      const url = new URL(result.url);
      expect(url.searchParams.get('body')).toBe('bad� x \u{1F600}');
      expect(url.searchParams.get('title')).toBe('title � \u{1F600}');
      expect(copied).toEqual(['bad� x \u{1F600}']);
    });
  });
});
