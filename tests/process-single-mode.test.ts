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
    const stop = vi.fn(() => Promise.resolve());
    await stopSingleModeSiblings(group, 'cmd:g:c', {
      getState: (pid) => ({ status: statusOf(pid) }),
      stop,
    });
    expect(stop.mock.calls).toEqual([['cmd:g:a'], ['cmd:g:b']]);
  });
});
