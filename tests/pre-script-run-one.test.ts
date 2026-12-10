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
    origin: { via: 'user' },
  };
}

describe('src/pre-script/run-one.ts', () => {
  it.each([
    ['running', 'Ya se está ejecutando (¿en otro workflow?)'],
    ['stopping', 'Todavía se está deteniendo'],
  ])(
    'turns a script that is still %s away, saying %j',
    async (status, reason) => {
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
      expect(result).toMatchObject({
        ok: false,
        error: 'already_running',
        reason,
      });
      expect(start).not.toHaveBeenCalled();
    },
  );
});
