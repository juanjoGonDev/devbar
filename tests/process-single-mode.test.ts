import { describe, expect, it, vi } from 'vitest';
import { normalizeGroup } from '../src/groups-model.js';
import {
  singleModeSiblings,
  stopSingleModeSiblings,
} from '../src/process/single-mode.js';

const commands = ['a', 'b', 'c'].map((id) => ({ id, name: id, command: id }));
const statuses: Record<string, string> = {
  'cmd:g:a': 'running',
  'cmd:g:b': 'stopping',
  'cmd:g:c': 'stopped',
};
const statusOf = (pid: string): string => statuses[pid] ?? 'stopped';

describe('src/process/single-mode.ts', () => {
  it('lists the live siblings of a single-mode group, never the command itself', () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    expect(singleModeSiblings(group, 'cmd:g:c', statusOf)).toEqual([
      'cmd:g:a',
      'cmd:g:b',
    ]);
    expect(singleModeSiblings(group, 'cmd:g:a', statusOf)).toEqual(['cmd:g:b']);
  });

  it('lists nothing for a group that is not single-mode', () => {
    const group = normalizeGroup({ id: 'g', commands });
    expect(singleModeSiblings(group, 'cmd:g:c', statusOf)).toEqual([]);
  });

  it('stops every live sibling', async () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    const live = { ...statuses };
    const stop = vi.fn((pid: string) => {
      live[pid] = 'stopped';
      return Promise.resolve({ ok: true });
    });
    const alone = await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: live[pid] ?? 'stopped' }),
      stop,
    });
    expect(alone).toBeNull();
    expect(stop.mock.calls).toEqual([['cmd:g:a'], ['cmd:g:b']]);
  });

  it('gives up at the first sibling still alive after its stop', async () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    const stop = vi.fn(() => Promise.resolve({ ok: true }));
    const alone = await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: statusOf(pid) }),
      stop,
    });
    expect(alone).toBe('otro comando del grupo sigue en marcha');
    expect(stop.mock.calls).toEqual([['cmd:g:a']]);
  });

  it('gives up when a sibling stop was refused even though its process ended', async () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    const live = { ...statuses };
    const stop = vi.fn((pid: string) => {
      live[pid] = 'stopped';
      return Promise.resolve({ ok: false, cancelled: true });
    });
    const alone = await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: live[pid] ?? 'stopped' }),
      stop,
    });
    expect(alone).toMatch(/no se ha ejecutado el comando de parada/);
    expect(stop.mock.calls).toEqual([['cmd:g:a']]);
  });

  it('goes on when a sibling stop command failed after its process ended', async () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    const live = { ...statuses };
    const stop = vi.fn((pid: string) => {
      live[pid] = 'stopped';
      return Promise.resolve({ ok: false });
    });
    const alone = await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: live[pid] ?? 'stopped' }),
      stop,
    });
    expect(alone).toBeNull();
  });

  it('names a declined sibling stop even when the sibling keeps running', async () => {
    const group = normalizeGroup({ id: 'g', mode: 'single', commands });
    const stop = vi.fn(() => Promise.resolve({ ok: false, cancelled: true }));
    const alone = await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: statusOf(pid) }),
      stop,
    });
    expect(alone).toMatch(/no se ha ejecutado el comando de parada/);
  });
});
