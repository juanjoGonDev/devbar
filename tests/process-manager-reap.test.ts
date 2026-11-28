import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { normalizeGroup } from '../src/groups-model.js';
import { makeCommandId } from '../src/compound-id.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';

/**
 * A stop settles only once the descendants that outlived the service's root
 * are reaped: a shutdown that went on before would leave them holding ports.
 */
const mocks = vi.hoisted(() => ({
  child: null as null | EventEmitter,
  reaped: null as null | (() => void),
}));

vi.mock('node:child_process', () => ({
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      pid: number;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 4242;
    mocks.child = child;
    return child;
  },
}));

vi.mock('../src/process/spawn.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/process/spawn.js')>()),
  softStop: () => {
    queueMicrotask(() => mocks.child?.emit('exit', null, 'SIGTERM'));
    return Promise.resolve(null);
  },
  // The reap's process-table read is slow: it answers when the test says.
  releaseSoftKill: () =>
    new Promise<void>((resolve) => {
      mocks.reaped = resolve;
    }),
}));

const { ProcessManager } = await import('../src/process-manager.js');

const GROUP: Group = normalizeGroup({
  id: 'g1',
  name: 'G',
  path: '/tmp',
  env: [],
  commands: [{ id: 'c1', name: 'Dev', command: 'true', env: [] }],
  actions: [],
  preSteps: [],
});

describe('src/process-manager.ts — stop waits for the reap', () => {
  it('resolves stopAll only after the outlived descendants are reaped', async () => {
    const pm = new ProcessManager({
      getGroup: () => GROUP,
      listGroups: () => [GROUP],
      getGlobalSettings: () => ({}) as GlobalSettings,
    });
    pm.start(makeCommandId('g1', 'c1'));
    let done = false;
    const stopped = pm.stopAll().then((result) => {
      done = true;
      return result;
    });
    await vi.waitFor(() => expect(mocks.reaped).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    // Still running meanwhile: a start now would find the port held.
    expect(pm.getState(makeCommandId('g1', 'c1')).status).toBe('running');
    mocks.reaped?.();
    await expect(stopped).resolves.toEqual({ ok: true, failed: [] });
    expect(pm.getState(makeCommandId('g1', 'c1')).status).toBe('stopped');
  });
});
