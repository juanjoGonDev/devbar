import fs from 'node:fs';
import path from 'node:path';
import { GH_BODY_MAX } from './gh-body.js';

/**
 * Creating the bug report issue with the GitHub CLI, for whoever has it
 * installed and logged in. gh publishes at once — there is no form to review
 * in the browser — so the dialog says so before the click, and every failure
 * here falls back to the URL + clipboard flow.
 */

/**
 * Runs a program without a shell; resolves its stdout, rejects on failure —
 * with `timedOut: true` on the error when it was killed for taking too long.
 * An aborted `signal` kills it.
 */
export type RunFile = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<string>;

export interface GhDeps {
  run: RunFile;
  /** Creates a fresh private dir (owner only) for the body file. */
  makeTempDir: () => string;
  /** Writes a NEW file: an existing one is an error, never overwritten. */
  writeFile: (target: string, text: string) => void;
  /** Removes the dir and whatever is in it. */
  removeDir: (dir: string) => void;
}

/** `child_process.execFile`'s callback form, as `execFileRunner` uses it. */
type ExecFile = (
  file: string,
  args: string[],
  options: {
    timeout: number;
    windowsHide: boolean;
    encoding: 'utf8';
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  },
  done: (error: (Error & { killed?: boolean }) | null, stdout: string) => void,
) => unknown;

/**
 * `file` in the first absolute PATH dir that has it (`.exe` on Windows),
 * or null: never a relative dir — the working directory included — where a
 * planted `gh` could run instead.
 */
function onPath(
  file: string,
  pathVar: string,
  exists: (candidate: string) => boolean,
): string | null {
  const name = process.platform === 'win32' ? `${file}.exe` : file;
  for (const dir of pathVar.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * The real `RunFile`: no shell, hidden, bounded, and with `env()` — the
 * login shell's PATH, or a DevBar opened from the Finder or a desktop
 * launcher would never find a Homebrew or ~/.local gh.
 */
export function execFileRunner(
  exec: ExecFile,
  env: () => NodeJS.ProcessEnv,
  exists: (candidate: string) => boolean = (candidate) =>
    fs.existsSync(candidate),
): RunFile {
  return (file, args, timeoutMs, signal) =>
    new Promise((resolve, reject) => {
      const vars = env();
      const found = onPath(file, vars.PATH ?? '', exists);
      if (!found) {
        reject(new Error(`${file} no está en el PATH`));
        return;
      }
      exec(
        found,
        [...args],
        {
          timeout: timeoutMs,
          windowsHide: true,
          encoding: 'utf8',
          env: vars,
          ...(signal ? { signal } : {}),
        },
        (error, stdout) => {
          // `killed`: the timeout ended it, so whatever it did may be done.
          if (error)
            reject(
              Object.assign(new Error(error.message), {
                timedOut: error.killed === true,
              }),
            );
          else resolve(stdout);
        },
      );
    });
}

/** Where to check whether an uncertain gh run created the issue. */
export const GH_ISSUES_URL = 'https://github.com/juanjoGonDev/devbar/issues';

/** Host-qualified: a GH_HOST in the environment cannot redirect it. */
const GH_REPO = 'github.com/juanjoGonDev/devbar';
const AUTH_TIMEOUT_MS = 5_000;
const CREATE_TIMEOUT_MS = 30_000;

const CUT_NOTE = '\n\n_(Informe recortado por el límite de GitHub)_';

/**
 * True when gh is installed and its ACTIVE github.com account is logged in:
 * an expired account elsewhere (another host, an inactive one) must not
 * turn the feature off.
 */
export async function ghReady(run: RunFile): Promise<boolean> {
  try {
    await run(
      'gh',
      ['auth', 'status', '--active', '--hostname', 'github.com'],
      AUTH_TIMEOUT_MS,
    );
    return true;
  } catch {
    return false;
  }
}

/** The body as is when it fits; otherwise its start, cut safely, plus a note. */
export function fitIssueBody(body: string): string {
  if (body.length <= GH_BODY_MAX) return body;
  let end = GH_BODY_MAX - CUT_NOTE.length;
  // A cut between the halves of a surrogate pair leaves a lone one.
  const code = body.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${body.slice(0, end)}${CUT_NOTE}`;
}

/**
 * gh may have created the issue without saying so (it timed out, or its
 * answer carried no URL): neither a failure to fall back from, nor a
 * success to retry.
 */
export class GhIssueUncertain extends Error {}

/**
 * `gh issue create` with the body in a file of a fresh private temp dir (a
 * command line could not hold it), removed afterwards whatever happens.
 * Resolves the issue URL. An aborted `signal` (DevBar quitting) kills gh
 * and removes the dir at once: the quit may not wait for gh to exit.
 */
export async function createGhIssue(
  deps: GhDeps,
  { title, body }: { title: string; body: string },
  signal?: AbortSignal,
): Promise<string> {
  const runCreate: RunFile = (file, args, timeoutMs) =>
    deps.run(file, args, timeoutMs, signal).catch((err: unknown) => {
      // Killed by the quit: gh may have published before it died.
      if (signal?.aborted) throw new GhIssueUncertain('DevBar se cerró');
      if ((err as { timedOut?: boolean }).timedOut)
        throw new GhIssueUncertain('gh tardó demasiado en responder');
      throw err;
    });
  const dir = deps.makeTempDir();
  const removeDir = (): void => {
    try {
      deps.removeDir(dir);
    } catch {
      // A temp dir left behind is the OS's to clean, never a failed report.
    }
  };
  signal?.addEventListener('abort', removeDir, { once: true });
  try {
    // Inside the try: a write that fails half-way leaves nothing behind.
    const bodyFile = path.join(dir, 'issue.md');
    deps.writeFile(bodyFile, fitIssueBody(body));
    const out = await runCreate(
      'gh',
      [
        'issue',
        'create',
        '--repo',
        GH_REPO,
        '--title',
        title,
        '--body-file',
        bodyFile,
      ],
      CREATE_TIMEOUT_MS,
    );
    const url = /https:\/\/\S+\/issues\/\d+/u.exec(out)?.[0];
    if (!url) throw new GhIssueUncertain('gh no devolvió la URL del issue');
    return url;
  } finally {
    signal?.removeEventListener('abort', removeDir);
    removeDir();
  }
}
