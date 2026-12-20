import { describe, expect, it, vi } from 'vitest';
import {
  registerRuntimeIpc,
  type RuntimeIpcDeps,
} from '../src/main/ipc/runtime-ipc.js';
import {
  makeAction,
  makeCommand,
  makeGroup,
  makeState,
  recordingIpc,
} from './helpers/main-fakes.js';
import type { Group, ProcessState } from '../src/domain-types.js';

function harness(
  groups: Group[] = [],
  overrides: Partial<RuntimeIpcDeps> = {},
) {
  const calls: string[] = [];
  const states = new Map<string, ProcessState>();
  const groupErrors = new Map<string, string | null>();
  const confirms = {
    confirmIfNeeded: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
    getContext: vi.fn(() => null),
    resolveConfirm: vi.fn(),
  };
  let switchResult: { ok: boolean; error?: string } = { ok: true };
  // The background remote refresh, under the test's control: what it reports,
  // and whether it answers at all (a refresh left hanging is how "the handler
  // does not wait for it" is proved).
  let refreshOutcome = { changed: false };
  let holdRefresh = false;
  let releaseRefresh: ((outcome: { changed: boolean }) => void) | null = null;
  const branchesChanged = vi.fn<(repoPath: string) => void>();
  const ipc = recordingIpc();
  registerRuntimeIpc(ipc, {
    configStore: {
      getGroup: (id) => groups.find((g) => g.id === id) ?? null,
      listGroups: () => groups,
    },
    processManager: {
      start: (pid) => {
        calls.push(`start:${pid}`);
        return { ok: true };
      },
      stop: (pid) => {
        calls.push(`stop:${pid}`);
        states.set(pid, makeState({ id: pid, status: 'stopped' }));
        return Promise.resolve({ ok: true });
      },
      getState: (id) => states.get(id) ?? makeState({ id }),
    },
    workflowRunner: {
      run: () => {
        calls.push('run');
        return Promise.resolve({ ok: true });
      },
      stop: () => {
        calls.push('stop');
        return { ok: true };
      },
    },
    gitManager: {
      listBranches: (p) => Promise.resolve({ ok: true, branches: [p] }),
      currentBranch: (p) => Promise.resolve({ ok: true, branch: p }),
      switchBranch: (_p, branch) => {
        calls.push(`switch:${branch}`);
        return Promise.resolve(switchResult);
      },
      refreshRemotes: (p) => {
        calls.push(`refresh:${p}`);
        if (!holdRefresh) return Promise.resolve(refreshOutcome);
        return new Promise<{ changed: boolean }>((resolve) => {
          releaseRefresh = resolve;
        });
      },
    },
    confirms,
    groupErrors,
    broadcast: () => calls.push('broadcast'),
    branchesChanged,
    ...overrides,
  });
  return {
    ipc,
    calls,
    states,
    groupErrors,
    confirms,
    branchesChanged,
    refreshReports: (changed: boolean) => {
      refreshOutcome = { changed };
    },
    holdRefresh: () => {
      holdRefresh = true;
    },
    releaseRefresh: (changed: boolean) => releaseRefresh?.({ changed }),
    failSwitch: (error: string) => {
      switchResult = { ok: false, error };
    },
    clearSwitchError: () => {
      switchResult = { ok: false };
    },
  };
}

/** Let the fire-and-forget refresh chain run before asserting on it. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('src/main/ipc/runtime-ipc.ts', () => {
  describe('registration', () => {
    it('claims every runtime channel', () => {
      expect(harness().ipc.channels()).toEqual([
        'actions:run',
        'prescriptConfirm:getContext',
        'prescriptConfirm:resolve',
        'process:start',
        'process:stop',
        'git:listBranches',
        'git:currentBranch',
        'git:switchBranch',
      ]);
    });
  });

  describe('actions:run', () => {
    it('starts the action and reports its process id', async () => {
      const h = harness([makeGroup({ actions: [makeAction({ id: 'a1' })] })]);
      await expect(
        h.ipc.invoke('actions:run', { groupId: 'g1', actionId: 'a1' }),
      ).resolves.toEqual({
        ok: true,
        processId: 'act:g1:a1',
        error: undefined,
      });
    });

    it('never starts an action whose confirmation was declined', async () => {
      const h = harness([makeGroup({ actions: [makeAction({ id: 'a1' })] })]);
      h.confirms.confirmIfNeeded.mockResolvedValue(false);
      await expect(
        h.ipc.invoke('actions:run', { groupId: 'g1', actionId: 'a1' }),
      ).resolves.toEqual({
        ok: false,
        cancelled: true,
        processId: 'act:g1:a1',
      });
      expect(h.calls).toEqual([]);
    });
  });

  describe('the confirmation modal', () => {
    it('answers the modal with its own context and resolves it', () => {
      const h = harness();
      h.ipc.invoke('prescriptConfirm:getContext', 't1');
      expect(h.confirms.getContext).toHaveBeenCalledWith('t1');
      expect(
        h.ipc.invoke('prescriptConfirm:resolve', {
          token: 't1',
          decision: 'confirm',
        }),
      ).toEqual({ ok: true });
      expect(h.confirms.resolveConfirm).toHaveBeenCalledWith('t1', 'confirm');
    });

    it('passes a postponed install on with its validated time', () => {
      const h = harness();
      const at = Date.now() + 60 * 60 * 1000;
      h.ipc.invoke('prescriptConfirm:resolve', {
        token: 't1',
        decision: 'later',
        at,
      });
      expect(h.confirms.resolveConfirm).toHaveBeenCalledWith('t1', 'later', {
        at,
        resume: true,
      });
      h.ipc.invoke('prescriptConfirm:resolve', {
        token: 't1',
        decision: 'confirm',
        resume: false,
      });
      expect(h.confirms.resolveConfirm).toHaveBeenLastCalledWith(
        't1',
        'confirm',
        { resume: false },
      );
      expect(() =>
        h.ipc.invoke('prescriptConfirm:resolve', {
          token: 't1',
          decision: 'confirm',
          resume: 'yes',
        }),
      ).toThrow();
      expect(() =>
        h.ipc.invoke('prescriptConfirm:resolve', {
          token: 't1',
          decision: 'later',
          at: Date.now() - 1,
        }),
      ).toThrow(/postponed install time/);
    });
  });

  describe('process:start', () => {
    it('refuses an unparseable process id', async () => {
      const h = harness();
      await expect(h.ipc.invoke('process:start', 'nonsense')).resolves.toEqual({
        ok: false,
        error: 'Invalid process id',
      });
    });

    it('starts a command after its confirmation', async () => {
      const h = harness([makeGroup({ commands: [makeCommand({ id: 'c1' })] })]);
      await expect(h.ipc.invoke('process:start', 'cmd:g1:c1')).resolves.toEqual(
        {
          ok: true,
        },
      );
      expect(h.calls).toContain('start:cmd:g1:c1');
    });

    it('stops nothing when the confirmation is declined', async () => {
      const h = harness([makeGroup({ commands: [makeCommand({ id: 'c1' })] })]);
      h.confirms.confirmIfNeeded.mockResolvedValue(false);
      await expect(h.ipc.invoke('process:start', 'cmd:g1:c1')).resolves.toEqual(
        {
          ok: false,
          cancelled: true,
        },
      );
      expect(h.calls).toEqual([]);
    });

    it('stops the other running commands of a single-mode group first', async () => {
      const h = harness([
        makeGroup({
          mode: 'single',
          commands: [makeCommand({ id: 'c1' }), makeCommand({ id: 'c2' })],
        }),
      ]);
      h.states.set('cmd:g1:c2', makeState({ status: 'running' }));
      await h.ipc.invoke('process:start', 'cmd:g1:c1');
      expect(h.calls).toEqual([
        'stop:cmd:g1:c2',
        'start:cmd:g1:c1',
        'broadcast',
      ]);
    });

    it('starts an action id without a single-mode sweep', async () => {
      const h = harness([makeGroup({ actions: [makeAction({ id: 'a1' })] })]);
      await h.ipc.invoke('process:start', 'act:g1:a1');
      expect(h.calls).toEqual(['start:act:g1:a1', 'broadcast']);
    });

    it('starts a command whose group is gone from the store', async () => {
      const h = harness();
      await h.ipc.invoke('process:start', 'cmd:ghost:c1');
      expect(h.calls).toContain('start:cmd:ghost:c1');
    });
  });

  describe('process:stop', () => {
    it('stops and broadcasts', async () => {
      const h = harness();
      await expect(h.ipc.invoke('process:stop', 'cmd:g1:c1')).resolves.toEqual({
        ok: true,
      });
      expect(h.calls).toEqual(['stop:cmd:g1:c1', 'broadcast']);
    });
  });

  describe('git', () => {
    it('reads branches through the group path', async () => {
      const h = harness([makeGroup({ path: '/repo' })]);
      await expect(h.ipc.invoke('git:listBranches', 'g1')).resolves.toEqual({
        ok: true,
        branches: ['/repo'],
      });
      await expect(h.ipc.invoke('git:currentBranch', 'g1')).resolves.toEqual({
        ok: true,
        branch: '/repo',
      });
    });

    it('answers the branch list without waiting for the remote catch-up', async () => {
      // The refresh is left hanging on purpose: if the handler awaited it,
      // this invoke would never settle and the test would time out instead of
      // returning the list the dropdown needs right now.
      const h = harness([makeGroup({ path: '/repo' })]);
      h.holdRefresh();
      await expect(h.ipc.invoke('git:listBranches', 'g1')).resolves.toEqual({
        ok: true,
        branches: ['/repo'],
      });
      expect(h.calls).toContain('refresh:/repo');
      expect(h.branchesChanged).not.toHaveBeenCalled();
      h.releaseRefresh(false);
    });

    it('tells the renderers once the catch-up really moved a ref', async () => {
      const h = harness([makeGroup({ path: '/repo' })]);
      h.refreshReports(true);
      await h.ipc.invoke('git:listBranches', 'g1');
      await settle();
      expect(h.branchesChanged).toHaveBeenCalledWith('/repo');
    });

    it('stays quiet when the catch-up brought nothing new', async () => {
      // `branches:changed` drops the cached branch list of EVERY group, so an
      // unconditional emit would reload every selector in the tray each time
      // one dropdown opened.
      const h = harness([makeGroup({ path: '/repo' })]);
      h.refreshReports(false);
      await h.ipc.invoke('git:listBranches', 'g1');
      await settle();
      expect(h.branchesChanged).not.toHaveBeenCalled();
    });

    it('never fetches for a group that is not there', async () => {
      const h = harness();
      h.refreshReports(true);
      await h.ipc.invoke('git:listBranches', 'ghost');
      await settle();
      expect(h.calls).toEqual([]);
      expect(h.branchesChanged).not.toHaveBeenCalled();
    });

    it('reports a group that is not there', async () => {
      const h = harness();
      for (const channel of ['git:listBranches', 'git:currentBranch'])
        await expect(h.ipc.invoke(channel, 'ghost')).resolves.toEqual({
          ok: false,
          error: 'Group not found',
        });
      await expect(
        h.ipc.invoke('git:switchBranch', { groupId: 'ghost', branch: 'main' }),
      ).resolves.toEqual({ ok: false, error: 'Group not found' });
    });

    it('stops the running services, switches, then restarts them', async () => {
      const h = harness([
        makeGroup({
          commands: [makeCommand({ id: 'c1' }), makeCommand({ id: 'c2' })],
        }),
      ]);
      h.states.set('cmd:g1:c1', makeState({ status: 'running' }));
      await expect(
        h.ipc.invoke('git:switchBranch', { groupId: 'g1', branch: 'main' }),
      ).resolves.toEqual({ ok: true });
      expect(h.calls).toEqual([
        'stop:cmd:g1:c1',
        'switch:main',
        'start:cmd:g1:c1',
        'broadcast',
      ]);
      expect(h.groupErrors.get('g1')).toBeNull();
    });

    it('records the git error and leaves the services stopped', async () => {
      const h = harness([makeGroup({ commands: [makeCommand({ id: 'c1' })] })]);
      h.states.set('cmd:g1:c1', makeState({ status: 'running' }));
      h.failSwitch('local changes');
      await expect(
        h.ipc.invoke('git:switchBranch', { groupId: 'g1', branch: 'main' }),
      ).resolves.toMatchObject({ ok: false });
      expect(h.groupErrors.get('g1')).toBe('local changes');
      expect(h.calls).not.toContain('start:cmd:g1:c1');
    });

    it('falls back to a generic message when git gave none', async () => {
      const h = harness([makeGroup()]);
      h.clearSwitchError();
      await h.ipc.invoke('git:switchBranch', { groupId: 'g1', branch: 'main' });
      expect(h.groupErrors.get('g1')).toBe('Unknown git error');
    });
  });
});
