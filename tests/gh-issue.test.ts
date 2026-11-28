import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createGhIssue,
  fitIssueBody,
  GH_BODY_LIMIT,
  ghReady,
  type GhDeps,
} from '../src/gh-issue.js';

const CREATED = 'https://github.com/juanjoGonDev/devbar/issues/140';

function fakeGh(
  answer: (file: string, args: readonly string[]) => string | Error,
) {
  const runs: { file: string; args: readonly string[]; timeoutMs: number }[] =
    [];
  /** What the body file held when gh read it. */
  const bodies: string[] = [];
  const files = new Map<string, string>();
  const removed: string[] = [];
  const deps: GhDeps = {
    run: (file, args, timeoutMs) => {
      runs.push({ file, args, timeoutMs });
      if (args.includes('--body-file'))
        bodies.push(
          files.get(args[args.indexOf('--body-file') + 1] ?? '') ?? '',
        );
      const out = answer(file, args);
      return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
    },
    tmpDir: () => path.join(path.sep, 'tmp'),
    writeFile: (target, text) => files.set(target, text),
    removeFile: (target) => {
      removed.push(target);
      files.delete(target);
    },
  };
  return { deps, runs, bodies, files, removed };
}

describe('src/gh-issue.ts', () => {
  describe('ghReady', () => {
    it('is ready when `gh auth status` succeeds', async () => {
      const gh = fakeGh(() => 'Logged in to github.com');
      await expect(ghReady(gh.deps.run)).resolves.toBe(true);
      expect(gh.runs).toEqual([
        { file: 'gh', args: ['auth', 'status'], timeoutMs: 5_000 },
      ]);
    });

    it('is not ready when gh is missing, fails or is not logged in', async () => {
      const gh = fakeGh(() => new Error('spawn gh ENOENT'));
      await expect(ghReady(gh.deps.run)).resolves.toBe(false);
    });
  });

  describe('createGhIssue', () => {
    it('creates the issue from a temp body file and answers its URL', async () => {
      const gh = fakeGh(() => `Creating issue\n${CREATED}\n`);
      const url = await createGhIssue(gh.deps, {
        title: 'Reporte de fallo',
        body: 'FULL REPORT',
      });
      expect(url).toBe(CREATED);
      const run = gh.runs[0];
      expect(run?.file).toBe('gh');
      expect(run?.args.slice(0, 7)).toEqual([
        'issue',
        'create',
        '--repo',
        'juanjoGonDev/devbar',
        '--title',
        'Reporte de fallo',
        '--body-file',
      ]);
      const bodyFile = run?.args[7] ?? '';
      expect(path.dirname(bodyFile)).toBe(path.join(path.sep, 'tmp'));
      expect(run?.timeoutMs).toBe(30_000);
      expect(gh.bodies).toEqual(['FULL REPORT']);
      expect(gh.removed).toEqual([bodyFile]);
      expect(gh.files.size).toBe(0);
    });

    it('deletes the temp body file when gh fails, and fails', async () => {
      const gh = fakeGh(() => new Error('HTTP 401'));
      await expect(
        createGhIssue(gh.deps, { title: 't', body: 'b' }),
      ).rejects.toThrow('HTTP 401');
      expect(gh.removed).toHaveLength(1);
      expect(gh.files.size).toBe(0);
    });

    it('fails when gh answers no issue URL', async () => {
      const gh = fakeGh(() => 'something unexpected');
      await expect(
        createGhIssue(gh.deps, { title: 't', body: 'b' }),
      ).rejects.toThrow('gh no devolvió la URL del issue');
    });
  });

  describe('fitIssueBody', () => {
    it('leaves a body under the limit untouched', () => {
      expect(fitIssueBody('short')).toBe('short');
    });

    it("cuts an oversized body under GitHub's limit and says so", () => {
      const fitted = fitIssueBody('x'.repeat(GH_BODY_LIMIT * 2));
      expect(fitted.length).toBeLessThan(GH_BODY_LIMIT);
      expect(fitted).toContain('portapapeles');
    });

    it('never leaves half a surrogate pair at the cut', () => {
      const body = '😀'.repeat(GH_BODY_LIMIT);
      const fitted = fitIssueBody(body);
      expect(() => encodeURIComponent(fitted)).not.toThrow();
    });
  });
});
