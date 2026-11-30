import { describe, expect, it, vi } from 'vitest';
import { normalizeGroup } from '../src/groups-model.js';
import { runOne, type RunHandle } from '../src/pre-script/run-one.js';

/** A pre-script whose previous run is still on its way out is not started. */
const GROUP = normalizeGroup({
  id: 'g1',
  name: 'G',
  path: '/tmp',
  env: [],
  commands: [],
  actions: [],
  preScripts: [{ id: 's1', name: 'Migrar', command: 'true' }],
});

function handle(): RunHandle {
  return {
    runId: 1,
    aggregatorId: 'pre:agg',
    cancelled: false,
    childPids: new Set(),
    doneScripts: 0,
    totalScripts: 1,
    status: 'running',
    _timedOutScripts: new Set(),
  };
}

describe('src/pre-script/run-one.ts', () => {
  it.each(['running', 'stopping'])(
    'turns a script that is still %s away as already running',
    async (status) => {
      const start = vi.fn(() => ({ ok: true }));
      const result = await runOne({ groupId: 'g1', scriptId: 's1' }, handle(), {
        processManager: {
          pushLog: () => undefined,
          on: () => undefined,
          removeListener: () => undefined,
          start,
          stop: () => Promise.resolve({ ok: true }),
          getState: () => ({ status }),
        },
        configStore: {
          getGroup: () => GROUP,
          getPipeline: () => ({ blocks: [], edges: [] }),
        },
        pushAggregatorLog: () => undefined,
        pushScriptLog: () => undefined,
        confirmScript: undefined,
      });
      expect(result).toMatchObject({ ok: false, error: 'already_running' });
      expect(start).not.toHaveBeenCalled();
    },
  );
});
