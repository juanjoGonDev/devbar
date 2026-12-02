import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createGhIssue,
  fitIssueBody,
  GhIssueUncertain,
  execFileRunner,
  ghReady,
  type GhDeps,
} from '../src/gh-issue.js';
import { GH_BODY_LIMIT } from '../src/gh-body.js';

const CREATED = 'https://github.com/juanjoGonDev/devbar/issues/140';

const PRIVATE_DIR = path.join(path.sep, 'tmp', 'devbar-issue-abc');

function fakeGh(
  answer: (file: string, args: readonly string[]) => string | Error,
  { failWrite = false }: { failWrite?: boolean } = {},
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
    makeTempDir: () => PRIVATE_DIR,
    writeFile: (target, text) => {
      // A failed write may still leave a partial file behind.
      files.set(target, failWrite ? text.slice(0, 1) : text);
      if (failWrite) throw new Error('ENOSPC');
    },
    removeDir: (dir) => {
      removed.push(dir);
      for (const file of [...files.keys()])
        if (path.dirname(file) === dir) files.delete(file);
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
        {
          file: 'gh',
          args: ['auth', 'status', '--active', '--hostname', 'github.com'],
          timeoutMs: 5_000,
        },
      ]);
    });

    it('is not ready when gh is missing, fails or is not logged in', async () => {
      const gh = fakeGh(() => new Error('spawn gh ENOENT'));
      await expect(ghReady(gh.deps.run)).resolves.toBe(false);
    });
  });

  describe('createGhIssue', () => {
    it('fits a body that redaction pushed past the limit, noting the cut only then', async () => {
      const gh = fakeGh(() => `${CREATED}\n`);
      // Main redacts the reviewed text again: `pwd=a` grows into
      // `pwd=[redacted]`, so a body at the limit can end up past it.
      await createGhIssue(gh.deps, {
        title: 'T',
        body: 'x'.repeat(GH_BODY_LIMIT),
      });
      await createGhIssue(gh.deps, { title: 'T', body: 'fits' });
      expect(gh.bodies[0]?.length).toBeLessThan(GH_BODY_LIMIT);
      expect(gh.bodies[0]).toContain('Informe recortado');
      expect(gh.bodies[1]).toBe('fits');
    });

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
        'github.com/juanjoGonDev/devbar',
        '--title',
        'Reporte de fallo',
        '--body-file',
      ]);
      const bodyFile = run?.args[7] ?? '';
      expect(path.dirname(bodyFile)).toBe(PRIVATE_DIR);
      expect(run?.timeoutMs).toBe(30_000);
      expect(gh.bodies).toEqual(['FULL REPORT']);
      expect(gh.removed).toEqual([PRIVATE_DIR]);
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

    it('ends gh and removes its private dir at once when DevBar quits', async () => {
      const gh = fakeGh(() => CREATED);
      const signals: Array<AbortSignal | undefined> = [];
      // gh hangs until it is killed.
      gh.deps.run = (_file, _args, _timeoutMs, signal) => {
        signals.push(signal);
        return new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () =>
            queueMicrotask(() =>
              reject(new Error('The operation was aborted')),
            ),
          ),
        );
      };
      const quit = new AbortController();
      const creating = createGhIssue(
        gh.deps,
        { title: 't', body: 'b' },
        quit.signal,
      );
      await Promise.resolve();
      quit.abort();
      // Removed before gh even answered: the quit does not wait for it.
      expect(gh.removed).toEqual([PRIVATE_DIR]);
      expect(signals).toEqual([quit.signal]);
      // gh may have published before it died: neither failed nor created.
      await expect(creating).rejects.toThrow(GhIssueUncertain);
      await expect(creating).rejects.toThrow('DevBar se cerró');
      expect(gh.files.size).toBe(0);
    });

    it('removes its private dir, partial file included, when the write fails', async () => {
      const gh = fakeGh(() => CREATED, { failWrite: true });
      await expect(
        createGhIssue(gh.deps, { title: 't', body: 'body' }),
      ).rejects.toThrow('ENOSPC');
      expect(gh.removed).toEqual([PRIVATE_DIR]);
      expect(gh.files.size).toBe(0);
      expect(gh.runs).toEqual([]);
    });

    it('cannot tell whether the issue exists when gh answers no URL', async () => {
      const gh = fakeGh(() => 'something unexpected');
      await expect(
        createGhIssue(gh.deps, { title: 't', body: 'b' }),
      ).rejects.toBeInstanceOf(GhIssueUncertain);
    });

    it('cannot tell either when gh timed out', async () => {
      const gh = fakeGh(() =>
        Object.assign(new Error('gh timed out'), { timedOut: true }),
      );
      await expect(
        createGhIssue(gh.deps, { title: 't', body: 'b' }),
      ).rejects.toBeInstanceOf(GhIssueUncertain);
    });

    it('knows no issue exists when gh refused outright', async () => {
      const gh = fakeGh(() => new Error('HTTP 401'));
      const error = await createGhIssue(gh.deps, {
        title: 't',
        body: 'b',
      }).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(GhIssueUncertain);
    });
  });

  describe('fitIssueBody', () => {
    it('leaves a body under the limit untouched', () => {
      expect(fitIssueBody('short')).toBe('short');
    });

    it("cuts an oversized body under GitHub's limit and says so", () => {
      const fitted = fitIssueBody('x'.repeat(GH_BODY_LIMIT * 2));
      expect(fitted.length).toBeLessThan(GH_BODY_LIMIT);
      expect(fitted).toContain('Informe recortado por el límite de GitHub');
      // The clipboard holds what the user copied, not necessarily all of it.
      expect(fitted).not.toContain('portapapeles');
    });

    it('never leaves half a surrogate pair at the cut', () => {
      const body = '😀'.repeat(GH_BODY_LIMIT);
      const fitted = fitIssueBody(body);
      expect(() => encodeURIComponent(fitted)).not.toThrow();
    });
  });

  describe('execFileRunner', () => {
    // What PATH lookup finds on this OS: gh.exe on Windows.
    const GH = process.platform === 'win32' ? 'gh.exe' : 'gh';
    const BREW = path.join(path.sep, 'opt', 'homebrew', 'bin');
    const USR = path.join(path.sep, 'usr', 'bin');

    it('runs gh with the login shell PATH, hidden and bounded', async () => {
      const seen: { file: string; args: string[]; options: unknown }[] = [];
      const run = execFileRunner(
        (file, args, options, done) => {
          seen.push({ file, args, options });
          done(null, 'ok');
        },
        () => ({
          PATH: [BREW, USR].join(path.delimiter),
        }),
        () => true,
      );
      await expect(run('gh', ['auth', 'status'], 5_000)).resolves.toBe('ok');
      expect(seen).toEqual([
        {
          file: path.join(BREW, GH),
          args: ['auth', 'status'],
          options: {
            timeout: 5_000,
            windowsHide: true,
            encoding: 'utf8',
            env: {
              PATH: [BREW, USR].join(path.delimiter),
            },
          },
        },
      ]);
    });

    it('hands gh the abort signal, so a quit kills it', async () => {
      const seen: unknown[] = [];
      const run = execFileRunner(
        (_file, _args, options, done) => {
          seen.push(options.signal);
          done(null, 'ok');
        },
        () => ({ PATH: BREW }),
        () => true,
      );
      const quit = new AbortController();
      await run('gh', ['issue', 'create'], 30_000, quit.signal);
      expect(seen).toEqual([quit.signal]);
    });

    it('runs gh by its absolute path found on PATH, never from the cwd', async () => {
      const seen: string[] = [];
      const run = execFileRunner(
        (file, _args, _options, done) => {
          seen.push(file);
          done(null, '');
        },
        () => ({
          PATH: ['.', BREW, USR].join(path.delimiter),
        }),
        (candidate) => candidate === path.join(BREW, GH),
      );
      await run('gh', [], 1);
      expect(seen).toEqual([path.join(BREW, GH)]);
    });

    it('fails without running anything when gh is on no PATH dir', async () => {
      let ran = false;
      const run = execFileRunner(
        () => {
          ran = true;
        },
        () => ({ PATH: USR }),
        () => false,
      );
      await expect(run('gh', [], 1)).rejects.toThrow('gh');
      expect(ran).toBe(false);
    });

    it('marks a run its timeout killed', async () => {
      const run = execFileRunner(
        (_file, _args, _options, done) =>
          done(Object.assign(new Error('killed'), { killed: true }), ''),
        () => ({ PATH: USR }),
        () => true,
      );
      await expect(run('gh', [], 1)).rejects.toMatchObject({ timedOut: true });
    });
  });
});
