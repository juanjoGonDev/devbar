import type { DownloadOptions } from './download-file.js';

type DownloadFile = (
  url: string,
  dest: string,
  options?: DownloadOptions,
) => Promise<string>;

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

/**
 * What a quit must stop in the updater: the automatic check loop, and every
 * download whichever flow started it — a quit must not wait on, nor leave
 * half-written, a ~100 MB transfer.
 */
export function createUpdateStopper(downloadFile: DownloadFile) {
  const quitting = new AbortController();
  let loop: ReturnType<typeof setInterval> | null = null;
  return {
    downloadFile: ((url, dest, options) =>
      downloadFile(url, dest, {
        ...options,
        signal: quitting.signal,
      })) as DownloadFile,
    /** `check` every five minutes until `stop`; starting twice is a no-op. */
    startLoop(check: () => void): void {
      loop ??= setInterval(check, CHECK_INTERVAL_MS);
    },
    stop(): void {
      if (loop) clearInterval(loop);
      loop = null;
      quitting.abort();
    },
  };
}
