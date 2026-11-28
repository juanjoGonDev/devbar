import path from 'node:path';

/**
 * Creating the bug report issue with the GitHub CLI, for whoever has it
 * installed and logged in. gh publishes at once — there is no form to review
 * in the browser — so the dialog says so before the click, and every failure
 * here falls back to the URL + clipboard flow.
 */

/** Runs a program without a shell; resolves its stdout, rejects on failure. */
export type RunFile = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>;

export interface GhDeps {
  run: RunFile;
  tmpDir: () => string;
  writeFile: (target: string, text: string) => void;
  removeFile: (target: string) => void;
}

const GH_REPO = 'juanjoGonDev/devbar';
const AUTH_TIMEOUT_MS = 5_000;
const CREATE_TIMEOUT_MS = 30_000;

/** GitHub refuses an issue body over 65 536 characters. */
export const GH_BODY_LIMIT = 65_536;
const CUT_NOTE =
  '\n\n_(Informe recortado por el límite de GitHub: el completo está en el portapapeles)_';
/** Room under the limit for the note and any counting slack. */
const BODY_MARGIN = 512;

/** True when gh is installed and logged in: `gh auth status` succeeds. */
export async function ghReady(run: RunFile): Promise<boolean> {
  try {
    await run('gh', ['auth', 'status'], AUTH_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

/** The body as is when it fits; otherwise its start, cut safely, plus a note. */
export function fitIssueBody(body: string): string {
  if (body.length <= GH_BODY_LIMIT - BODY_MARGIN) return body;
  let end = GH_BODY_LIMIT - BODY_MARGIN - CUT_NOTE.length;
  // A cut between the halves of a surrogate pair leaves a lone one.
  const code = body.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${body.slice(0, end)}${CUT_NOTE}`;
}

/**
 * `gh issue create` with the body in a temp file (a command line could not
 * hold it), removed afterwards whatever happens. Resolves the issue URL.
 */
export async function createGhIssue(
  deps: GhDeps,
  { title, body }: { title: string; body: string },
): Promise<string> {
  const bodyFile = path.join(
    deps.tmpDir(),
    `devbar-issue-${String(Date.now())}.md`,
  );
  deps.writeFile(bodyFile, fitIssueBody(body));
  try {
    const out = await deps.run(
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
    if (!url) throw new Error('gh no devolvió la URL del issue');
    return url;
  } finally {
    try {
      deps.removeFile(bodyFile);
    } catch {
      // A temp file left behind is the OS's to clean, never a failed report.
    }
  }
}
