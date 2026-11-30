import { afterEach, describe, expect, it, vi } from 'vitest';
import { processGroup } from '../src/process/service-jobs.js';

/** An errno error, as `process.kill` throws it. */
const errno = (code: string): Error => Object.assign(new Error(code), { code });

describe('src/process/service-jobs.ts — processGroup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is empty once no process of the group is left', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('ESRCH');
    });
    expect(processGroup(4242).empty()).toBe(true);
    expect(kill).toHaveBeenCalledWith(-4242, 0);
  });

  it('is not empty while a member runs, even one it may not signal', () => {
    vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(processGroup(4242).empty()).toBe(false);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('EPERM');
    });
    expect(processGroup(4242).empty()).toBe(false);
  });

  it('cannot tell on any other failure', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('EINVAL');
    });
    expect(processGroup(4242).empty()).toBeNull();
  });

  it('ends the whole group at once, gone or not', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('ESRCH');
    });
    expect(() => processGroup(4242).terminate()).not.toThrow();
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(() => processGroup(4242).close()).not.toThrow();
  });
});
