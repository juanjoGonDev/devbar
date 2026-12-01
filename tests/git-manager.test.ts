import { execFileSync } from 'node:child_process';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REMOTE_REFRESH_MIN_INTERVAL_MS,
  currentBranch,
  listBranches,
  refreshRemotes,
  resetRemoteRefreshForTests,
  switchBranch,
} from '../src/git-manager.js';

/**
 * listBranches' failure classification drives the tray branch selector:
 * only the git diagnostics that PROVE "not a repository" may set
 * isRepo: false (the UI then hides the selector with a TTL); anything
 * else must stay an unclassified operational failure. These cases are
 * exercised against the real git binary (CI images always have it).
 */
// A bare `return` inside a test body is reported by vitest as PASSED, so a
// branch that never ran looks identical to one that did — and the root case
// below is the default in many container CI images. These conditions gate the
// tests through skipIf instead, so a vanished branch shows up in the summary.
const IS_WINDOWS = process.platform === 'win32';
const IS_ROOT =
  typeof process.geteuid === 'function' && process.geteuid() === 0;

describe('listBranches failure classification', () => {
  it('a plain directory (not a git repo) is classified isRepo: false', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-notrepo-'));
    try {
      const res = await listBranches(dir);
      expect(res.ok).toBe(false);
      expect(res.isRepo).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a missing directory is classified isRepo: false (cannot change to…)', async () => {
    // git -C <gone> fails with "fatal: cannot change to '<path>':
    // No such file or directory" (stable in the forced C locale) — the
    // same UI verdict as a non-repo, so a deleted/renamed project folder
    // hides the selector instead of leaving it stuck on "Cargando…".
    const res = await listBranches(
      path.join(os.tmpdir(), 'devbar-does-not-exist-xyz'),
    );
    expect(res.ok).toBe(false);
    expect(res.isRepo).toBe(false);
  });

  // Skipped on Windows (0o000 does not block traversal there, so the path
  // would read as "missing" — isRepo: false — and the assertion below would
  // fail for the wrong reason) and as root (or with CAP_DAC_OVERRIDE, which
  // traverses 0o000 anyway, so the premise only holds unprivileged).
  it.skipIf(IS_WINDOWS || IS_ROOT)(
    'a permission-denied path is an operational failure, not "not a repo"',
    async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-noperm-'));
      const locked = path.join(base, 'locked');
      fs.mkdirSync(locked, { mode: 0o000 });
      try {
        // git -C <locked>/inner fails with "fatal: cannot change to
        // '…': Permission denied" — that diagnostic says nothing about
        // whether the folder is a repository, so no isRepo verdict.
        const res = await listBranches(path.join(locked, 'inner'));
        expect(res.ok).toBe(false);
        expect(res.isRepo).toBeUndefined();
      } finally {
        fs.chmodSync(locked, 0o755);
        fs.rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('an actual repository resolves its branches', async () => {
    // The devbar checkout itself is a repository (tests run from the repo
    // root). A missing git binary is NOT an environment to skip for: every
    // test in this suite drives the real binary, and this repo's CI always
    // ships it — so assert it is there rather than returning early, which
    // vitest would report as a pass with no assertion run at all.
    expect(() =>
      execFileSync('git', ['--version'], { stdio: 'ignore' }),
    ).not.toThrow();
    const res = await listBranches(process.cwd());
    expect(res.ok).toBe(true);
    expect(res.isRepo).toBe(true);
    expect(Array.isArray(res.branches)).toBe(true);
  });
});

/**
 * `currentBranch` and `switchBranch` drive the tray's branch selector. Both
 * shell out, so they are exercised against the real binary over a throwaway
 * repository with a throwaway `origin` beside it — the only way to reach the
 * branch that exists only on the remote, and the pull that follows a checkout.
 */
describe('switching branches against a real repository', () => {
  let base: string;
  let repo: string;
  let origin: string;

  /** git with an identity of its own, so a bare CI image can still commit. */
  function git(cwd: string, ...args: string[]): string {
    return execFileSync(
      'git',
      [
        '-c',
        'user.email=devbar@example.com',
        '-c',
        'user.name=DevBar Tests',
        '-c',
        'commit.gpgsign=false',
        '-C',
        cwd,
        ...args,
      ],
      // stderr captured too: `git push` narrates on it, and that noise would
      // otherwise land in the middle of the test report.
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }

  function commit(message: string): void {
    fs.writeFileSync(path.join(repo, 'file.txt'), `${message}\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', message);
  }

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-git-'));
    origin = path.join(base, 'origin.git');
    repo = path.join(base, 'work');
    fs.mkdirSync(origin);
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], {
      stdio: 'ignore',
    });
    git(repo, 'init', '-b', 'main');
    // Off deliberately: with git's DWIM on, `git checkout <branch>` invents a
    // local branch from a unique remote-tracking one all by itself, which
    // would hide whether the code creates it explicitly. Plenty of people run
    // with it off, and the code must not depend on it.
    git(repo, 'config', 'checkout.guess', 'false');
    commit('primero');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-u', 'origin', 'main');
    // A branch that lives ONLY on the remote, so a checkout has to create it.
    git(repo, 'checkout', '-b', 'solo-remota');
    commit('en la remota');
    git(repo, 'push', 'origin', 'solo-remota');
    git(repo, 'checkout', 'main');
    git(repo, 'branch', '-D', 'solo-remota');
    // And one that exists locally, for the plain checkout path.
    git(repo, 'branch', 'local-y-remota');
    git(repo, 'push', 'origin', 'local-y-remota');
    // A branch that was never pushed: there is no origin/<branch> to pull,
    // which is the ordinary state of work in progress.
    git(repo, 'branch', 'solo-local');
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  describe('currentBranch', () => {
    it('reads the branch that is checked out', async () => {
      const res = await currentBranch(repo);
      expect(res.ok).toBe(true);
      expect(res.branch).toBe('main');
    });

    it('says so when the group has no path configured at all', async () => {
      const res = await currentBranch('');
      expect(res).toEqual({ ok: false, error: 'No git repo configured' });
    });

    it('reports git failing instead of inventing a branch', async () => {
      const res = await currentBranch(
        path.join(os.tmpdir(), 'devbar-no-existe-xyz'),
      );
      expect(res.ok).toBe(false);
      expect(res.branch).toBeUndefined();
      expect(res.error).toBeTruthy();
    });
  });

  describe('listBranches', () => {
    it('lists local and remote branches once each, sorted', async () => {
      const res = await listBranches(repo);
      expect(res.ok).toBe(true);
      // `solo-remota` exists only as origin/solo-remota, `solo-local` only
      // as a local ref, and `main` exists twice and must still appear once.
      expect(res.branches).toEqual([
        'local-y-remota',
        'main',
        'solo-local',
        'solo-remota',
      ]);
    });

    it('says so when the group has no path configured at all', async () => {
      const res = await listBranches('');
      expect(res).toEqual({
        ok: false,
        isRepo: false,
        error: 'No git repo configured',
      });
    });

    it('never offers the remote itself as a branch', async () => {
      // Every `git clone` writes refs/remotes/origin/HEAD, and its SHORT name
      // is plain `origin` — indistinguishable from a branch called that. It
      // was landing in the selector, where picking it detaches HEAD.
      const clone = path.join(base, 'clon');
      execFileSync('git', ['clone', origin, clone], { stdio: 'ignore' });
      const res = await listBranches(clone);
      expect(res.ok).toBe(true);
      expect(res.branches).not.toContain('origin');
      expect(res.branches).toContain('main');
    });

    it('leaves out the remote HEAD pointer, which is not a branch', async () => {
      execFileSync(
        'git',
        ['-C', repo, 'remote', 'set-head', 'origin', 'main'],
        {
          stdio: 'ignore',
        },
      );
      const res = await listBranches(repo);
      expect(res.branches).not.toContain('HEAD');
      expect(res.branches).toContain('main');
    });
  });

  describe('switchBranch', () => {
    it('says so when the group has no path configured at all', async () => {
      const res = await switchBranch('', 'main');
      expect(res).toEqual({ ok: false, error: 'No git repo configured' });
    });

    it('says so when no branch was named', async () => {
      const res = await switchBranch(repo, '');
      expect(res).toEqual({ ok: false, error: 'No branch specified' });
    });

    it('checks out a branch that already exists locally, and pulls it', async () => {
      const res = await switchBranch(repo, 'local-y-remota');
      expect(res).toEqual({ ok: true });
      expect((await currentBranch(repo)).branch).toBe('local-y-remota');
    });

    it('switches to a branch that was never pushed', async () => {
      // The checkout succeeds and there is nothing to pull, because there is
      // no origin/solo-local. Reporting the missing remote ref as a failure
      // told the user the switch had not worked while leaving them on the
      // branch they asked for.
      const res = await switchBranch(repo, 'solo-local');
      expect(res).toEqual({ ok: true });
      expect((await currentBranch(repo)).branch).toBe('solo-local');
      await switchBranch(repo, 'main');
    });

    it('fast-forwards a branch the remote has moved past', async () => {
      // The checkout alone would leave the reader on yesterday's commit: the
      // pull is what makes "switch to this branch" mean what it says.
      const clone = path.join(base, 'clone');
      execFileSync('git', ['clone', origin, clone], { stdio: 'ignore' });
      git(clone, 'checkout', 'local-y-remota');
      fs.writeFileSync(path.join(clone, 'file.txt'), 'desde otro sitio\n');
      git(clone, 'add', '.');
      git(clone, 'commit', '-m', 'avance');
      git(clone, 'push', 'origin', 'local-y-remota');

      await switchBranch(repo, 'main');
      const res = await switchBranch(repo, 'local-y-remota');
      expect(res).toEqual({ ok: true });
      expect(
        fs
          .readFileSync(path.join(repo, 'file.txt'), 'utf8')
          .replace(/\r\n/g, '\n'),
      ).toBe('desde otro sitio\n');
    });

    it('creates a branch that only exists on the remote', async () => {
      const res = await switchBranch(repo, 'solo-remota');
      expect(res).toEqual({ ok: true });
      expect((await currentBranch(repo)).branch).toBe('solo-remota');
      expect(
        fs
          .readFileSync(path.join(repo, 'file.txt'), 'utf8')
          .replace(/\r\n/g, '\n'),
      ).toBe('en la remota\n');
    });

    it('refuses to switch over uncommitted work', async () => {
      await switchBranch(repo, 'main');
      fs.writeFileSync(path.join(repo, 'file.txt'), 'a medias\n');
      try {
        const res = await switchBranch(repo, 'local-y-remota');
        expect(res.ok).toBe(false);
        // The refusal quotes git's own entry: a tree the user believes is
        // clean has to say WHAT git saw, or the message is unfalsifiable.
        expect(res.error).toContain('commit or stash first');
        expect(res.error).toContain('M file.txt');
        // and it really did not move
        expect((await currentBranch(repo)).branch).toBe('main');
      } finally {
        execFileSync('git', ['-C', repo, 'checkout', '--', '.'], {
          stdio: 'ignore',
        });
      }
    });

    it('switches with untracked files present, as git itself would', () => {
      // An editor folder, a scratch note, a tool's config: untracked files
      // are the ordinary state of a working copy and a checkout carries them
      // across untouched. Refusing over them blocked switching on a tree git
      // considers clean.
      const stray = path.join(repo, 'NOTES-sin-seguimiento.md');
      const strayDir = path.join(repo, '.alguna-herramienta');
      return (async () => {
        await switchBranch(repo, 'main');
        fs.writeFileSync(stray, 'apuntes\n');
        fs.mkdirSync(strayDir, { recursive: true });
        fs.writeFileSync(path.join(strayDir, 'config.json'), '{}\n');
        try {
          const res = await switchBranch(repo, 'local-y-remota');
          expect(res).toEqual({ ok: true });
          expect((await currentBranch(repo)).branch).toBe('local-y-remota');
          // And they are still there afterwards.
          expect(fs.existsSync(stray)).toBe(true);
        } finally {
          fs.rmSync(stray, { force: true });
          fs.rmSync(strayDir, { recursive: true, force: true });
          await switchBranch(repo, 'main');
        }
      })();
    });

    it('reports a branch neither side has, without moving', async () => {
      await switchBranch(repo, 'main');
      const res = await switchBranch(repo, 'no-existe-en-ningun-sitio');
      expect(res.ok).toBe(false);
      expect(res.error).toBeTruthy();
      expect((await currentBranch(repo)).branch).toBe('main');
    });

    it('reports the failure of the dirty-check itself', async () => {
      const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-plain-'));
      // git translates its messages: pin the locale so the assertion holds on
      // a machine set to another language.
      vi.stubEnv('LC_ALL', 'C');
      try {
        const res = await switchBranch(notRepo, 'main');
        expect(res.ok).toBe(false);
        expect(res.error).toContain('not a git repository');
      } finally {
        vi.unstubAllEnvs();
        fs.rmSync(notRepo, { recursive: true, force: true });
      }
    });

    it('reports a fetch that could not reach its remote', async () => {
      const lonely = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-lonely-'));
      try {
        execFileSync('git', ['init', '-b', 'main', lonely], {
          stdio: 'ignore',
        });
        const res = await switchBranch(lonely, 'otra');
        expect(res.ok).toBe(false);
        expect(res.error).toBeTruthy();
      } finally {
        fs.rmSync(lonely, { recursive: true, force: true });
      }
    });
  });
});

/**
 * `refreshRemotes` is what keeps that selector honest. `refs/remotes` holds
 * only what the last fetch brought, so a branch pushed five minutes ago is
 * invisible until something fetches. It runs BEHIND the dropdown, which is why
 * it has to be cheap (throttled, and shared between overlapping calls) and
 * completely silent when the network is not there.
 */
describe('refreshRemotes', () => {
  let base: string;
  let repo: string;
  let origin: string;
  /** Fake wall clock, so the throttle window can be crossed in no time. */
  let clockMs = 0;

  function plainGit(cwd: string, ...args: string[]): void {
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
  }

  /**
   * Branches are created straight inside the bare `origin` — that is exactly
   * what "somebody else pushed while you were working" looks like from here,
   * without a second clone to keep in step.
   */
  function branchOnRemote(name: string): void {
    plainGit(origin, 'branch', name, 'main');
  }

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-refresh-'));
    origin = path.join(base, 'origin.git');
    repo = path.join(base, 'work');
    const seed = path.join(base, 'seed');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], {
      stdio: 'ignore',
    });
    fs.mkdirSync(seed);
    plainGit(seed, 'init', '-b', 'main');
    fs.writeFileSync(path.join(seed, 'file.txt'), 'primero\n');
    plainGit(seed, 'add', '.');
    plainGit(
      seed,
      '-c',
      'user.email=devbar@example.com',
      '-c',
      'user.name=DevBar Tests',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'primero',
    );
    plainGit(seed, 'remote', 'add', 'origin', origin);
    plainGit(seed, 'push', 'origin', 'main');
    execFileSync('git', ['clone', origin, repo], { stdio: 'ignore' });
  });

  beforeEach(() => {
    clockMs = 0;
    resetRemoteRefreshForTests(() => clockMs);
  });

  afterAll(() => {
    // Hand the real clock back: this module's state outlives the suite.
    resetRemoteRefreshForTests();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('brings a branch that appeared on the remote, and says so', async () => {
    branchOnRemote('nacida-fuera');
    await expect(refreshRemotes(repo)).resolves.toEqual({ changed: true });
    expect((await listBranches(repo)).branches).toContain('nacida-fuera');
  });

  it('says nothing changed when the remote has not moved', async () => {
    await refreshRemotes(repo);
    resetRemoteRefreshForTests(() => clockMs);
    await expect(refreshRemotes(repo)).resolves.toEqual({ changed: false });
  });

  it('counts a branch the remote deleted as a change, and drops it', async () => {
    branchOnRemote('efimera');
    await refreshRemotes(repo);
    expect((await listBranches(repo)).branches).toContain('efimera');
    resetRemoteRefreshForTests(() => clockMs);
    plainGit(origin, 'branch', '-D', 'efimera');
    await expect(refreshRemotes(repo)).resolves.toEqual({ changed: true });
    expect((await listBranches(repo)).branches).not.toContain('efimera');
  });

  it('skips a refresh inside the throttle window and runs one after it', async () => {
    await refreshRemotes(repo);
    branchOnRemote('tarde-o-temprano');

    clockMs += REMOTE_REFRESH_MIN_INTERVAL_MS - 1;
    await expect(refreshRemotes(repo)).resolves.toEqual({ changed: false });
    // Not merely "reported nothing": no fetch happened at all.
    expect((await listBranches(repo)).branches).not.toContain(
      'tarde-o-temprano',
    );

    clockMs += 1;
    await expect(refreshRemotes(repo)).resolves.toEqual({ changed: true });
    expect((await listBranches(repo)).branches).toContain('tarde-o-temprano');
  });

  it('shares one refresh between calls that overlap', async () => {
    branchOnRemote('a-la-vez');
    const first = refreshRemotes(repo);
    const second = refreshRemotes(repo);
    // Identity rather than a fetch counter: the contract IS that the second
    // caller is handed the refresh already running instead of starting one.
    expect(second).toBe(first);
    await expect(first).resolves.toEqual({ changed: true });
    await expect(second).resolves.toEqual({ changed: true });
  });

  it('stays silent in a repository that has no origin', async () => {
    // Offline, no remote, a credential prompt refused: all the same to the
    // selector, which has already answered from local refs. Reporting an
    // error here would turn a working dropdown into a broken-looking one.
    const lonely = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-lonely-r-'));
    try {
      execFileSync('git', ['init', '-b', 'main', lonely], { stdio: 'ignore' });
      await expect(refreshRemotes(lonely)).resolves.toEqual({ changed: false });
    } finally {
      fs.rmSync(lonely, { recursive: true, force: true });
    }
  });

  it('stays silent on a path that is not a repository at all', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-plain-r-'));
    try {
      await expect(refreshRemotes(plain)).resolves.toEqual({ changed: false });
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  it('touches nothing when the group has no path configured', async () => {
    // `git -C ''` is a documented no-op for git, so without the guard the
    // fetch would run against whatever directory this process happens to be
    // sitting in — here, a real repository with a branch waiting on its
    // remote, which must still be waiting when this returns.
    const previousCwd = process.cwd();
    process.chdir(repo);
    try {
      branchOnRemote('nunca-pedida');
      await expect(refreshRemotes('')).resolves.toEqual({ changed: false });
      expect((await listBranches(repo)).branches).not.toContain('nunca-pedida');
    } finally {
      process.chdir(previousCwd);
    }
  });
});
