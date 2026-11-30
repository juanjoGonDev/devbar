import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Job objects come from koffi, loaded only on Windows and only once: a
 * failure is said once, and the services stop by their root as before.
 * (The kernel32 calls themselves only run on Windows CI.)
 */
async function load(platform: NodeJS.Platform) {
  vi.resetModules();
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  return import('../src/process/windows-job.js');
}

describe('src/process/windows-job.ts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers no jobs off Windows, loading nothing', async () => {
    const { windowsJobs } = await load('darwin');
    const loader = vi.fn(() => () => null);
    expect(windowsJobs(loader)).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });

  it('loads the job API once on Windows', async () => {
    const { windowsJobs } = await load('win32');
    const factory = () => null;
    const loader = vi.fn(() => factory);
    expect(windowsJobs(loader)).toBe(factory);
    expect(windowsJobs(loader)).toBe(factory);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('says once that koffi did not load, then stops by the root', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { windowsJobs } = await load('win32');
    const loader = vi.fn((): never => {
      throw new Error('Cannot find the native Koffi module');
    });
    expect(windowsJobs(loader)).toBeNull();
    expect(windowsJobs(loader)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Cannot find the native Koffi module'),
    );
  });
});
