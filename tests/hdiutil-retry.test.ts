import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const script = path.join(repositoryRoot, 'scripts', 'verify-macos-release.sh');
const temporaryDirectories: string[] = [];

/**
 * Stands in for hdiutil, reproducing the transient the CI runner hit: the first
 * `HD_TEST_FAILURES` calls fail with "Resource temporarily unavailable", then
 * it succeeds. Paths arrive through the environment, so nothing is interpolated
 * into a shell command.
 */
const HDIUTIL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$HD_TEST_LOG"
count=$(cat "$HD_TEST_COUNT")
count=$((count + 1))
printf '%s' "$count" > "$HD_TEST_COUNT"
if [ "$count" -le "$HD_TEST_FAILURES" ]; then
  echo "hdiutil: verify failed - Resource temporarily unavailable" >&2
  exit 1
fi
exit 0
`;

/*
 * The harness is written to a FILE and handed to bash as an argument, never as
 * a `bash -c` program. Building that program out of absolute paths — which
 * come from `import.meta.url` and `tmpdir()` — is what CodeQL flags as
 * js/shell-command-injection-from-environment. Paths arrive as environment
 * values the script reads, quoted, so none of them is ever interpreted.
 *
 * Invoking the script by path also keeps $0 different from the script under
 * test, which its entrypoint guard compares against BASH_SOURCE — they have to
 * disagree so sourcing does not verify a real release.
 */
const HARNESS = `set -uo pipefail
export PATH="$HARNESS_BIN:$PATH"
source "$HARNESS_SCRIPT"
hdiutil_retry "test verify" hdiutil verify /nowhere.dmg
`;

interface Fixture {
  binDirectory: string;
  harness: string;
  log: string;
  counter: string;
}

async function fakeHdiutil(): Promise<Fixture> {
  const directory = await mkdtemp(path.join(tmpdir(), 'devbar-hdiutil-'));
  temporaryDirectories.push(directory);
  const binDirectory = path.join(directory, 'bin');
  await mkdir(binDirectory, { recursive: true });
  const fixture: Fixture = {
    binDirectory,
    harness: path.join(directory, 'harness.sh'),
    log: path.join(directory, 'calls.log'),
    counter: path.join(directory, 'count'),
  };
  await writeFile(fixture.harness, HARNESS);
  await writeFile(fixture.counter, '0');
  await writeFile(path.join(binDirectory, 'hdiutil'), HDIUTIL_STUB);
  await chmod(path.join(binDirectory, 'hdiutil'), 0o755);
  return fixture;
}

async function runRetry(
  fixture: Fixture,
  failures: number,
  delay = '0',
): Promise<{ code: number; calls: string[]; stderr: string }> {
  let code = 0;
  let stderr = '';
  try {
    ({ stderr } = await execFileAsync('bash', [fixture.harness], {
      env: {
        ...process.env,
        HARNESS_BIN: fixture.binDirectory,
        HARNESS_SCRIPT: script,
        HDIUTIL_RETRY_DELAY: delay,
        // A no-op instead of sleep: the backoff is asserted from the
        // warnings, without the test waiting for it.
        HDIUTIL_SLEEP: 'true',
        HD_TEST_LOG: fixture.log,
        HD_TEST_COUNT: fixture.counter,
        HD_TEST_FAILURES: String(failures),
      },
    }));
  } catch (error: unknown) {
    const failed = error as { code?: number; stderr?: string };
    code = Number(failed.code ?? 1);
    stderr = failed.stderr ?? '';
  }
  const log = await readFile(fixture.log, 'utf8').catch(() => '');
  return { code, calls: log.split('\n').filter(Boolean), stderr };
}

describe.skipIf(process.platform !== 'darwin')(
  'scripts/verify-macos-release.sh — hdiutil retry',
  () => {
    afterEach(async () => {
      while (temporaryDirectories.length) {
        const directory = temporaryDirectories.pop();
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    });

    describe('release verification hdiutil retry', () => {
      it('calls hdiutil once when it is healthy', async () => {
        const { code, calls } = await runRetry(await fakeHdiutil(), 0);
        expect(code).toBe(0);
        expect(calls).toHaveLength(1);
      });

      it('retries past a transient failure and still succeeds', async () => {
        const { code, calls } = await runRetry(await fakeHdiutil(), 2);
        expect(code).toBe(0);
        expect(calls).toHaveLength(3);
      });

      it('gives up on the attempt budget instead of retrying forever', async () => {
        const { code, calls } = await runRetry(await fakeHdiutil(), 99);
        expect(code).not.toBe(0);
        expect(calls).toHaveLength(6);
      });

      it('doubles the wait after each failure, so a busy runner gets time to recover', async () => {
        const { code, stderr } = await runRetry(await fakeHdiutil(), 4, '3');
        expect(code).toBe(0);
        const waits = [...stderr.matchAll(/retrying in (\d+)s/g)].map((m) =>
          Number(m[1]),
        );
        expect(waits).toEqual([3, 6, 12, 24]);
      });

      it('passes the arguments through untouched', async () => {
        const { calls } = await runRetry(await fakeHdiutil(), 0);
        expect(calls[0]).toBe('verify /nowhere.dmg');
      });
    });
  },
);
