import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPassed, runShellLine } from '../src/process/shell-line.js';

describe.skipIf(process.platform === 'win32')(
  'src/process/shell-line.ts',
  () => {
    let dir: string;
    let previousShell: string | undefined;
    let previousHome: string | undefined;
    beforeAll(() => {
      previousShell = process.env.SHELL;
      previousHome = process.env.HOME;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-shell-line-'));
      process.env.SHELL = '/bin/bash';
      process.env.HOME = dir;
    });
    afterAll(() => {
      if (previousShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = previousShell;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const options = (timeoutMs = 5000) => ({
      cwd: dir,
      env: process.env,
      timeoutMs,
    });

    it('returns the exit code and what the line printed', async () => {
      const result = await runShellLine('echo hola; exit 3', options());
      expect(result).toMatchObject({ code: 3, timedOut: false, error: null });
      expect(result.output.trim()).toBe('hola');
    });

    it('streams each line to the caller', async () => {
      const lines: string[] = [];
      await runShellLine('echo a; printf b >&2', {
        ...options(),
        onLine: (line) => lines.push(line),
      });
      expect(lines.sort()).toEqual(['a', 'b']);
    });

    it('kills a line that does not finish in time', async () => {
      const started = Date.now();
      const result = await runShellLine('sleep 20', options(200));
      expect(result.timedOut).toBe(true);
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('settles a timed-out line even when an escaped process keeps its output open', async () => {
      const started = Date.now();
      const result = await runShellLine(
        'setsid sleep 30 & sleep 30',
        options(200),
      );
      expect(result, JSON.stringify(result)).toMatchObject({ timedOut: true });
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('ignores what the shell startup files print when only its own output counts', async () => {
      fs.writeFileSync(path.join(dir, '.bashrc'), 'echo Now using node\n');
      try {
        const silent = await runShellLine('true', {
          ...options(),
          ownOutputOnly: true,
        });
        const loud = await runShellLine('echo up', {
          ...options(),
          ownOutputOnly: true,
        });
        expect(silent.output).toBe('');
        expect(loud.output.trim()).toBe('up');
      } finally {
        fs.rmSync(path.join(dir, '.bashrc'));
      }
    });

    it('keeps a character split across two chunks whole', async () => {
      const result = await runShellLine(
        "printf '\\303'; sleep 0.1; printf '\\261\\n'",
        options(),
      );
      expect(result.output.trim()).toBe('ñ');
    });

    it('passes a check only on exit 0, and on output when it must print', () => {
      const base = { output: '', timedOut: false, error: null };
      expect(checkPassed({ ...base, code: 0 }, false)).toBe(true);
      expect(checkPassed({ ...base, code: 0 }, true)).toBe(false);
      expect(checkPassed({ ...base, code: 0, output: 'x' }, true)).toBe(true);
      expect(checkPassed({ ...base, code: 1, output: 'x' }, false)).toBe(false);
      expect(checkPassed({ ...base, code: 0, timedOut: true }, false)).toBe(
        false,
      );
    });
  },
);
