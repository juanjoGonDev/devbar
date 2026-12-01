import { errorMessage } from './ipc-validators.js';
import type { DownloadOptions } from './download-file.js';
import type { PhaseStore } from './update-phase.js';

/**
 * Download an update artifact and check it against the release's
 * SHA256SUMS.txt, walking the phase machine as it goes (downloading with
 * progress → verifying, or the matching failure). Shared by background
 * staging and the assisted/Linux flows, so every route reports progress and
 * failures the same way.
 *
 * The integrity seal is required on every platform — the ad-hoc signature
 * carries no publisher identity, so a missing manifest leaves no trust anchor.
 * Fail closed: a file that is not verified is deleted and never handed on.
 */

export interface VerifiedDownloadDeps {
  repo: { owner: string; repo: string };
  downloadFile: (
    url: string,
    dest: string,
    options?: DownloadOptions,
  ) => Promise<string>;
  fetchReleaseSha256: (
    owner: string,
    repo: string,
    version: string,
  ) => Promise<Map<string, string> | null>;
  verifySha256: (
    filePath: string,
    expected: string | undefined,
  ) => Promise<boolean>;
  removeFile: (target: string) => void;
}

export type VerifiedDownload =
  | { ok: true; digest: string }
  | {
      ok: false;
      step: 'download' | 'verify';
      reason: string;
      /** The quit aborted it: no failure to report or fall back from. */
      aborted?: true;
    };

/** A request the app's quit aborted (Node's AbortError / ABORT_ERR). */
const isAbort = (err: unknown): boolean =>
  err instanceof Error &&
  (err.name === 'AbortError' ||
    (err as NodeJS.ErrnoException).code === 'ABORT_ERR');

export async function downloadVerified(
  deps: VerifiedDownloadDeps,
  phase: PhaseStore,
  input: { version: string; url: string; dest: string; fileName: string },
): Promise<VerifiedDownload> {
  const { version, url, dest, fileName } = input;
  phase.set({ state: 'downloading', version, received: 0, total: null });
  try {
    await deps.downloadFile(url, dest, {
      onProgress: ({ received, total }) =>
        phase.set({ state: 'downloading', version, received, total }),
    });
  } catch (err) {
    const reason = errorMessage(err);
    deps.removeFile(dest); // a partial file must not look like a download
    // The quit aborted it: nothing failed, so no failure phase either —
    // the release is simply still available.
    if (isAbort(err)) {
      phase.set({ state: 'available', version });
      return { ok: false, step: 'download', reason, aborted: true };
    }
    phase.set({ state: 'download-failed', version, reason });
    return { ok: false, step: 'download', reason };
  }
  phase.set({ state: 'verifying', version });
  try {
    const manifest = await deps.fetchReleaseSha256(
      deps.repo.owner,
      deps.repo.repo,
      version,
    );
    if (!manifest) throw new Error('no se pudo obtener SHA256SUMS.txt');
    const digest = manifest.get(fileName);
    if (!(await deps.verifySha256(dest, digest)) || !digest)
      throw new Error('el hash de la descarga no coincide con SHA256SUMS.txt');
    return { ok: true, digest };
  } catch (err) {
    const reason = errorMessage(err);
    deps.removeFile(dest);
    phase.set({ state: 'verify-failed', version, reason });
    return { ok: false, step: 'verify', reason };
  }
}

/** How long a scheduled version waits after each failed staging: 5, 15,
 *  30, then every 60 minutes. */
const STAGING_RETRY_MS = [5, 15, 30, 60].map((minutes) => minutes * 60_000);

/**
 * The failed stagings of each version this launch. One no retry can help,
 * or not scheduled to install, waits for an explicit retry (`delete`); a
 * scheduled one tries again after a growing wait. `failed` tells whether a
 * failure is the version's first: the one a banner announces.
 */
export function createStagingRetries(now = (): number => Date.now()) {
  const failures = new Map<string, { count: number; retryAt: number }>();
  return {
    /** `version` may not stage now. */
    has: (version: string): boolean =>
      now() < (failures.get(version)?.retryAt ?? -Infinity),
    failed(version: string, forGood: boolean): boolean {
      const count = (failures.get(version)?.count ?? 0) + 1;
      const wait =
        STAGING_RETRY_MS[Math.min(count, STAGING_RETRY_MS.length) - 1] ?? 0;
      failures.set(version, {
        count,
        retryAt: forGood ? Infinity : now() + wait,
      });
      return count === 1;
    },
    /** An explicit retry: it may stage at once. */
    delete: (version: string): void => {
      const failure = failures.get(version);
      if (failure) failure.retryAt = -Infinity;
    },
  };
}
