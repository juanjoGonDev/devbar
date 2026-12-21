import { describe, expect, it, vi } from 'vitest';
import {
  createRuntimeActions,
  type RuntimeActionsDeps,
} from '../src/main/runtime-actions.js';
import type { Group, ProcessState } from '../src/domain-types.js';
import {
  makeAction,
  makeCommand,
  makeGroup,
  makeState,
} from './helpers/main-fakes.js';

/**
 * The runtime actions shared by the IPC handlers and «Control remoto». The
 * IPC suite (tests/main-ipc-runtime.test.ts) pins each action's behaviour
 * through its channel; this one covers what only a non-IPC caller needs.
 */

function harness(groups: Group[]) {
  /** Services whose stop fails. */
  const failing = new Set<string>();
  const ended = new Map<string, { ok: boolean; cancelled?: boolean }>();
  const sideEffects = new Map<string, () => void>();
  const calls: string[] = [];
  const states = new Map<string, ProcessState>();
  const origins: string[] = [];
  const deps: RuntimeActionsDeps = {
    configStore: {
      getGroup: (id) => groups.find((g) => g.id === id) ?? null,
      listGroups: () => groups,
    },
    processManager: {
      start: (pid, origin) => {
        calls.push(`start:${pid}`);
        origins.push(`start:${origin?.via ?? 'none'}`);
        return { ok: true };
      },
      stop: (pid, _signal, origin) => {
        calls.push(`stop:${pid}`);
        origins.push(`stop:${origin?.via ?? 'none'}`);
        sideEffects.get(pid)?.();
        if (!failing.has(pid))
          states.set(pid, makeState({ id: pid, status: 'stopped' }));
        return Promise.resolve(ended.get(pid) ?? { ok: !failing.has(pid) });
      },
      getState: (id) => states.get(id) ?? makeState({ id }),
    },
    workflowRunner: {
      run: (id, cause, origin) => {
        calls.push(`run:${id}:${cause}`);
        origins.push(`run:${origin?.via ?? 'none'}`);
        return Promise.resolve({ ok: true });
      },
      stop: (id) => {
        calls.push(`stop:${id}`);
        return { ok: true };
      },
    },
    gitManager: {
      listBranches: () => Promise.resolve({ ok: true, branches: [] }),
      currentBranch: () => Promise.resolve({ ok: true, branch: 'main' }),
      switchBranch: () => Promise.resolve({ ok: true }),
      refreshRemotes: () => Promise.resolve({ changed: false }),
    },
    confirms: {
      confirmIfNeeded: (_target, _group, origin) => {
        origins.push(`confirm:${origin?.via ?? 'none'}`);
        return Promise.resolve(true);
      },
    },
    groupErrors: new Map(),
    broadcast: () => calls.push('broadcast'),
    branchesChanged: vi.fn(),
  };
  return {
    runtime: createRuntimeActions(deps),
    calls,
    states,
    failing,
    ended,
    sideEffects,
    origins,
  };
}

const guarded = makeGroup({
  id: 'g1',
  commands: [
    makeCommand({ id: 'web', confirm: true }),
    makeCommand({ id: 'api' }),
  ],
  actions: [
    makeAction({ id: 'seed', confirm: true }),
    makeAction({ id: 'lint' }),
  ],
});

describe('src/main/runtime-actions.ts', () => {
  describe('run origin', () => {
    it('says the user started it when nobody says otherwise', async () => {
      const { runtime, origins } = harness([guarded]);
      await runtime.startProcess('cmd:g1:web');
      expect(origins).toEqual(['confirm:user', 'start:user']);
    });

    it('carries an assistant origin to the confirmation and the spawn', async () => {
      const { runtime, origins } = harness([guarded]);
      const mcp = {
        via: 'mcp' as const,
        clientId: 'c1',
        clientName: 'Claude Code',
        callId: 'x',
      };
      await runtime.runAction('g1', 'seed', mcp);
      await runtime.runWorkflow('wf1', mcp);
      expect(origins).toEqual(['confirm:mcp', 'start:mcp', 'run:mcp']);
    });
  });

  describe('needsConfirm', () => {
    it('is true for a command or an action that asks before starting', () => {
      const { runtime } = harness([guarded]);

      expect(runtime.needsConfirm('cmd:g1:web')).toBe(true);
      expect(runtime.needsConfirm('act:g1:seed')).toBe(true);
    });

    it('is false for one that starts straight away', () => {
      const { runtime } = harness([guarded]);

      expect(runtime.needsConfirm('cmd:g1:api')).toBe(false);
      expect(runtime.needsConfirm('act:g1:lint')).toBe(false);
    });

    it('is false for anything it cannot find', () => {
      const { runtime } = harness([guarded]);

      expect(runtime.needsConfirm('cmd:g1:nope')).toBe(false);
      expect(runtime.needsConfirm('cmd:nope:web')).toBe(false);
      expect(runtime.needsConfirm('pre:g1:s1')).toBe(false);
      expect(runtime.needsConfirm('garbage')).toBe(false);
    });
  });

  describe('stopAll', () => {
    it('stops every running command and leaves the rest alone', async () => {
      const { runtime, calls, states } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));

      const result = await runtime.stopAll();

      expect(result).toEqual({ ok: true, stopped: 1, failed: 0 });
      expect(calls).toEqual(['stop:cmd:g1:web', 'broadcast']);
    });

    it('counts the stops that worked apart from those that did not', async () => {
      const { runtime, states, failing } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      states.set('cmd:g1:api', makeState({ status: 'running' }));
      failing.add('cmd:g1:api');

      await expect(runtime.stopAll()).resolves.toEqual({
        ok: false,
        stopped: 1,
        failed: 1,
      });
    });

    it('counts as stopped a command whose stop command was declined after its process ended', async () => {
      const { runtime, states, ended } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      ended.set('cmd:g1:web', { ok: false, cancelled: true });

      await expect(runtime.stopAll()).resolves.toEqual({
        ok: true,
        stopped: 1,
        failed: 0,
      });
    });
  });

  describe('switchBranch', () => {
    it('waits for a stopping command too, but brings back only the running ones', async () => {
      const { runtime, calls, states } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      states.set('cmd:g1:api', makeState({ status: 'stopping' }));

      await expect(runtime.switchBranch('g1', 'dev')).resolves.toEqual({
        ok: true,
      });

      expect(calls).toEqual([
        'stop:cmd:g1:web',
        'stop:cmd:g1:api',
        'start:cmd:g1:web',
        'broadcast',
      ]);
    });
  });

  describe('single mode', () => {
    it('does not start next to a command that refused to stop', async () => {
      const group = makeGroup({
        id: 'g1',
        mode: 'single',
        commands: [makeCommand({ id: 'web' }), makeCommand({ id: 'api' })],
      });
      const { runtime, calls, states, failing } = harness([group]);
      states.set('cmd:g1:api', makeState({ status: 'running' }));
      failing.add('cmd:g1:api');

      const result = await runtime.startProcess('cmd:g1:web');

      expect(result).toMatchObject({ ok: false });
      expect(calls).toEqual(['stop:cmd:g1:api', 'broadcast']);
    });

    it('says the start stopped at a sibling whose stop command was declined', async () => {
      const group = makeGroup({
        id: 'g1',
        mode: 'single',
        commands: [makeCommand({ id: 'web' }), makeCommand({ id: 'api' })],
      });
      const { runtime, states, ended } = harness([group]);
      states.set('cmd:g1:api', makeState({ status: 'running' }));
      ended.set('cmd:g1:api', { ok: false, cancelled: true });

      await expect(runtime.startProcess('cmd:g1:web')).resolves.toEqual({
        ok: false,
        error:
          'No se ha arrancado: no se ha ejecutado el comando de parada de otro comando del grupo',
      });
    });

    it('does not start when another command of the group came up while it stopped the first', async () => {
      const group = makeGroup({
        id: 'g1',
        mode: 'single',
        commands: [
          makeCommand({ id: 'web' }),
          makeCommand({ id: 'api' }),
          makeCommand({ id: 'db' }),
        ],
      });
      const { runtime, calls, states, sideEffects } = harness([group]);
      states.set('cmd:g1:api', makeState({ status: 'running' }));
      sideEffects.set('cmd:g1:api', () =>
        states.set('cmd:g1:db', makeState({ status: 'running' })),
      );

      const result = await runtime.startProcess('cmd:g1:web');

      expect(result).toMatchObject({ ok: false });
      expect(calls).not.toContain('start:cmd:g1:web');
    });
  });

  describe('stop origin', () => {
    it('hands the stop origin on, also to the siblings a single-mode start stops', async () => {
      const group = makeGroup({
        id: 'g1',
        mode: 'single',
        commands: [makeCommand({ id: 'web' }), makeCommand({ id: 'api' })],
      });
      const { runtime, states, origins } = harness([group]);
      const mcp = {
        via: 'mcp' as const,
        clientId: 'c',
        clientName: 'Claude',
        callId: 'k',
      };
      states.set('cmd:g1:api', makeState({ status: 'running' }));

      await runtime.stopProcess('cmd:g1:web', mcp);
      await runtime.startProcess('cmd:g1:web', mcp);

      expect(origins.filter((o) => o.startsWith('stop:'))).toEqual([
        'stop:mcp',
        'stop:mcp',
      ]);
    });
  });

  describe('switchBranch refused', () => {
    it('switches when a stop command failed after its process ended', async () => {
      const { runtime, calls, states, ended } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      ended.set('cmd:g1:web', { ok: false });

      await expect(runtime.switchBranch('g1', 'dev')).resolves.toEqual({
        ok: true,
      });
      expect(calls).toEqual([
        'stop:cmd:g1:web',
        'start:cmd:g1:web',
        'broadcast',
      ]);
    });

    it('keeps the branch and brings the command back when its stop command was declined', async () => {
      const { runtime, calls, states, ended } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      ended.set('cmd:g1:web', { ok: false, cancelled: true });

      const result = await runtime.switchBranch('g1', 'dev');

      expect(result).toMatchObject({ ok: false });
      expect(calls).toEqual([
        'stop:cmd:g1:web',
        'start:cmd:g1:web',
        'broadcast',
      ]);
    });

    it('keeps the branch when a command refuses to stop', async () => {
      const { runtime, calls, states, failing } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      failing.add('cmd:g1:web');

      const result = await runtime.switchBranch('g1', 'dev');

      expect(result).toMatchObject({ ok: false });
      expect(calls).toEqual(['stop:cmd:g1:web', 'broadcast']);
    });

    it('brings back what it already stopped when another command refuses', async () => {
      const { runtime, calls, states, failing } = harness([guarded]);
      states.set('cmd:g1:web', makeState({ status: 'running' }));
      states.set('cmd:g1:api', makeState({ status: 'running' }));
      failing.add('cmd:g1:api');

      const result = await runtime.switchBranch('g1', 'dev');

      expect(result).toMatchObject({ ok: false });
      expect(calls).toEqual([
        'stop:cmd:g1:web',
        'stop:cmd:g1:api',
        'start:cmd:g1:web',
        'broadcast',
      ]);
    });
  });

  describe('runWorkflow / stopWorkflow', () => {
    it('runs a workflow as a manual run and stops it', async () => {
      const { runtime, calls } = harness([guarded]);

      await runtime.runWorkflow('w1');
      runtime.stopWorkflow('w1');

      expect(calls).toEqual(['run:w1:manual', 'stop:w1']);
    });
  });
});
