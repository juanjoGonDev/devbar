import { describe, expect, it } from 'vitest';
import { SpawnOrigins } from '../src/process/spawn-origins.js';
import { SCHEDULE_ORIGIN, USER_ORIGIN } from '../src/run-origin.js';

describe('src/process/spawn-origins.ts', () => {
  it('remembers who started each process and adds nothing without a hook', () => {
    const origins = new SpawnOrigins();
    expect(origins.originOf('g::c')).toBeNull();
    expect(origins.extrasFor('g::c', SCHEDULE_ORIGIN)).toEqual({ env: {} });
    expect(origins.originOf('g::c')).toBe(SCHEDULE_ORIGIN);
  });

  it('asks the hook for the extras of every spawn until it is removed', () => {
    const origins = new SpawnOrigins();
    const calls: string[] = [];
    origins.setHook((id) => {
      calls.push(id);
      return { env: { DEVBAR_ASK_TOKEN: `t-${id}` }, pathDir: '/ask/bin' };
    });
    expect(origins.extrasFor('g::a', USER_ORIGIN)).toEqual({
      env: { DEVBAR_ASK_TOKEN: 't-g::a' },
      pathDir: '/ask/bin',
    });
    origins.setHook(null);
    expect(origins.extrasFor('g::b', USER_ORIGIN)).toEqual({ env: {} });
    expect(calls).toEqual(['g::a']);
  });
});
