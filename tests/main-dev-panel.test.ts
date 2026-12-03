import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import {
  createDevHooks,
  createFixtureHost,
  fixtureEnvironment,
  registerDevPanel,
  type DevPanelDeps,
} from '../src/main/dev-panel.js';
import type { DevHooks } from '../src/dev/dev-ipc.js';
import { createWindowRegistry } from '../src/main/renderer-bus.js';
import {
  makeAction,
  makeCommand,
  makeGroup,
  makePreScript,
} from './helpers/main-fakes.js';
import { workflow } from './helpers/workflows.js';
import type { AvailableUpdate } from '../src/domain-types.js';

const fixtures: DevPanelDeps['fixtures'] = {
  environment: () => ({
    platform: 'linux',
    execPath: '/opt/devbar',
    tmpDir: '/tmp',
    repoPath: null,
  }),
  setOverlay: () => undefined,
  runningWorkflowIds: () => [],
  stopWorkflow: () => Promise.resolve(),
  processIds: () => [],
  stop: () => Promise.resolve({ ok: true }),
  removeState: () => undefined,
  refresh: () => undefined,
};

const simulated: AvailableUpdate = {
  version: '1.3.0',
  url: '',
  dmgUrl: null,
  zipUrl: null,
  setupUrl: null,
  appImageUrl: null,
  debUrl: null,
};

function deps(overrides: Partial<DevPanelDeps> = {}) {
  const calls: string[] = [];
  const base: DevPanelDeps = {
    currentVersion: () => '1.2.0',
    setSimulatedUpdate: () => calls.push('setSimulatedUpdate'),
    setSimulatedTrayColor: () => calls.push('setSimulatedTrayColor'),
    setSimulatedTrayCount: () => calls.push('setSimulatedTrayCount'),
    applyTrayTitleCount: () => calls.push('applyTrayTitleCount'),
    refreshTrayIcon: () => calls.push('refreshTrayIcon'),
    broadcastUpdateStatus: () => calls.push('broadcastUpdateStatus'),
    showBanner: () => calls.push('showBanner'),
    showFallbackBanner: () => calls.push('showFallbackBanner'),
    showCompletionNotification: () => calls.push('showCompletionNotification'),
    confirms: {
      confirmInteractive: (script, groupName) => {
        calls.push(`confirm:${script.name}:${script.command}:${groupName}`);
        return Promise.resolve(true);
      },
      previewInstall: (version) => {
        calls.push(`askToInstall:${version}`);
        return Promise.resolve(false);
      },
    },
    toast: () => calls.push('toast'),
    problemReports: {
      assistantProposed: () => true,
      pending: () => [],
      settle: () => undefined,
      resetLimits: () => undefined,
    },
    installedBundle: () => '/Applications/DevBar.app',
    updatesDir: () => '/home/updates',
    stageFromZip: (_zip, update) => {
      calls.push(`stage:${update.version}`);
      return Promise.resolve();
    },
    removeFile: () => calls.push('removeFile'),
    stagedVersion: () => '1.2.0',
    pruneStagedUpdates: (keep) => calls.push(`prune:${keep}`),
    fixtures,
    registry: createWindowRegistry(() => null),
    configStore: { listGroups: () => [], listWorkflows: () => [] },
    temporaryMarks: () => [],
    ...overrides,
  };
  return { base, calls };
}

describe('src/main/dev-panel.ts', () => {
  describe('createDevHooks', () => {
    it('marks sample items as temporary, then shows the real ones again', () => {
      const registry = createWindowRegistry(() => null);
      const sent: unknown[][] = [];
      registry.listeners.add({
        send: (channel: string, payload: unknown) =>
          void sent.push([channel, payload]),
      });
      const real = [
        {
          kind: 'workflow' as const,
          groupId: null,
          id: 'w9',
          client: 'Codex',
          until: 'devbar_closes' as const,
        },
      ];
      const d = deps({
        registry,
        temporaryMarks: () => real,
        configStore: {
          listGroups: () => [
            makeGroup({ id: 'g1' }),
            makeGroup({
              id: 'g2',
              commands: [makeCommand({ id: 'c1' })],
              actions: [makeAction({ id: 'a1' })],
              preScripts: [makePreScript({ id: 'p1' })],
            }),
          ],
          listWorkflows: () => [
            workflow('w1', { kind: 'manual', confirm: false }),
          ],
        },
      });
      const hooks = createDevHooks(d.base);
      hooks.previewTemporary(true);
      hooks.previewTemporary(false);
      const client = 'Claude Code (simulado)';
      // Each with another lifetime, so every wording of the tooltip shows.
      expect(sent).toEqual([
        [
          'mcp:temporary',
          [
            {
              kind: 'group',
              groupId: 'g1',
              id: 'g1',
              client,
              until: 'devbar_closes',
            },
            {
              kind: 'command',
              groupId: 'g2',
              id: 'c1',
              client,
              until: 'after_run',
              seconds: 600,
            },
            {
              kind: 'action',
              groupId: 'g2',
              id: 'a1',
              client,
              until: 'session_ends',
            },
            {
              kind: 'prescript',
              groupId: 'g2',
              id: 'p1',
              client,
              until: 'session_ends',
              deferred: true,
            },
            {
              kind: 'workflow',
              groupId: null,
              id: 'w1',
              client,
              until: 'after_time',
              dueAt: expect.any(Number) as unknown,
            },
          ],
        ],
        ['mcp:temporary', real],
      ]);
    });

    it('repaints the tray and re-broadcasts after a simulated update', () => {
      const d = deps();
      createDevHooks(d.base).setSimulatedUpdate(null);
      expect(d.calls).toEqual([
        'setSimulatedUpdate',
        'refreshTrayIcon',
        'broadcastUpdateStatus',
      ]);
    });

    it('applies a forced count to the title before repainting', () => {
      const d = deps();
      createDevHooks(d.base).setSimulatedTrayCount(3);
      expect(d.calls).toEqual([
        'setSimulatedTrayCount',
        'applyTrayTitleCount',
        'refreshTrayIcon',
      ]);
    });

    it('forwards the simple delegations', () => {
      const d = deps();
      const hooks = createDevHooks(d.base);
      hooks.setSimulatedTrayColor('error');
      hooks.showBanner('t', 'b');
      hooks.showFallbackBanner('t', 'b');
      hooks.showCompletionNotification('t', 'b');
      hooks.askToInstall('1.3.0');
      hooks.openPrescriptConfirm('vpn', 'connect');
      hooks.toast('ok', 'hi');
      expect(hooks.currentVersion()).toBe('1.2.0');
      expect(hooks.installedBundle()).toBe('/Applications/DevBar.app');
      expect(hooks.updatesDir()).toBe('/home/updates');
      expect(hooks.fixtures).toBe(fixtures);
      expect(d.calls).toEqual([
        'setSimulatedTrayColor',
        'showBanner',
        'showFallbackBanner',
        'showCompletionNotification',
        'askToInstall:1.3.0',
        'confirm:vpn:connect:null',
        'toast',
      ]);
    });

    it('prunes by what IS staged after a local staging run', async () => {
      const d = deps();
      await createDevHooks(d.base).stageLocalUpdate('/tmp/a.zip', simulated);
      expect(
        d.calls,
        'prunes by the staged 1.2.0, not the asked 1.3.0',
      ).toEqual(['stage:1.3.0', 'removeFile', 'prune:1.2.0']);
    });

    it('hands the release to the updater, which publishes it with its copy', async () => {
      const d = deps({
        stageFromZip: () =>
          Promise.reject(new Error('aviso de instalación abierto')),
      });
      await expect(
        createDevHooks(d.base).stageLocalUpdate('/tmp/a.zip', simulated),
      ).rejects.toThrow('aviso de instalación abierto');
      expect(d.calls, 'never published on its own').toEqual([
        'removeFile',
        'prune:1.2.0',
      ]);
    });

    it('keeps a staging that worked, and prunes, when the zip cannot be removed', async () => {
      const d = deps({
        removeFile: () => {
          d.calls.push('removeFile');
          throw new Error('EPERM');
        },
      });
      await expect(
        createDevHooks(d.base).stageLocalUpdate('/tmp/a.zip', simulated),
      ).resolves.toBeUndefined();
      expect(d.calls).toEqual(['stage:1.3.0', 'removeFile', 'prune:1.2.0']);
    });

    it('still cleans up when staging fails, and prunes nothing with no staged copy', async () => {
      const d = deps({
        stageFromZip: () => Promise.reject(new Error('bad zip')),
        stagedVersion: () => null,
      });
      await expect(
        createDevHooks(d.base).stageLocalUpdate('/tmp/a.zip', simulated),
      ).rejects.toThrow('bad zip');
      expect(d.calls).toEqual(['removeFile']);
    });
  });

  describe('registerDevPanel', () => {
    it('does nothing when the panel did not ship with this build', () => {
      const load = vi.fn();
      registerDevPanel(false, deps().base, load as never);
      expect(load).not.toHaveBeenCalled();
    });

    it('hands the hooks to the panel when it did', async () => {
      const received: DevHooks[] = [];
      registerDevPanel(true, deps().base, () =>
        Promise.resolve({
          registerDevIpc: (hooks: DevHooks) => received.push(hooks),
        }),
      );
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received[0]?.currentVersion()).toBe('1.2.0');
    });

    it('swallows a missing module, which is the packaged-build case', async () => {
      const load = vi.fn(() => Promise.reject(new Error('not found')));
      registerDevPanel(true, deps().base, load);
      await vi.waitFor(() => expect(load).toHaveBeenCalled());
    });
  });

  describe('createFixtureHost', () => {
    it('cancels a listed workflow run and waits for it to settle', async () => {
      const calls: string[] = [];
      let settle: () => void = () => undefined;
      const inFlight = new Promise<{ ok: boolean }>((resolve) => {
        settle = () => {
          calls.push('settled');
          resolve({ ok: false });
        };
      });
      const host = createFixtureHost({
        app: { isPackaged: true, getAppPath: () => '/app' },
        pathExists: () => true,
        setOverlay: () => undefined,
        listWorkflows: () => [{ id: 'fixture-wf-largo' }, { id: 'quiet' }],
        workflowRunner: {
          isRunning: (id) => id === 'fixture-wf-largo',
          stop: (id) => {
            calls.push(`cancel:${id}`);
            settle();
            return { ok: true };
          },
          current: (id) => (id === 'fixture-wf-largo' ? inFlight : null),
        },
        processManager: {
          allStates: () => [],
          stop: () => Promise.resolve({ ok: true }),
          removeState: () => undefined,
        },
        refresh: () => undefined,
      });

      expect(host.runningWorkflowIds()).toEqual(['fixture-wf-largo']);
      await host.stopWorkflow('fixture-wf-largo');
      await host.stopWorkflow('quiet');
      expect(calls).toEqual(['cancel:fixture-wf-largo', 'settled']);
    });

    it('hands the overlay the process manager and the repaint it needs', async () => {
      const calls: string[] = [];
      const host = createFixtureHost({
        app: { isPackaged: true, getAppPath: () => '/app' },
        pathExists: () => true,
        setOverlay: (overlay) =>
          calls.push(`overlay:${overlay?.groups.length ?? 0}`),
        listWorkflows: () => [{ id: 'w1' }, { id: 'w2' }],
        workflowRunner: {
          isRunning: (id) => id === 'w2',
          stop: () => ({ ok: true }),
          current: () => null,
        },
        processManager: {
          allStates: () => [{ id: 'cmd:g:a' }, { id: 'act:g:b' }],
          stop: (id) => {
            calls.push(`stop:${id}`);
            return Promise.resolve({ ok: true });
          },
          removeState: (id) => calls.push(`remove:${id}`),
        },
        refresh: () => calls.push('refresh'),
      });

      expect(host.processIds()).toEqual(['cmd:g:a', 'act:g:b']);
      expect(host.runningWorkflowIds()).toEqual(['w2']);
      await host.stop('cmd:g:a');
      host.removeState('cmd:g:a');
      host.setOverlay(null);
      host.refresh();
      expect(calls).toEqual([
        'stop:cmd:g:a',
        'remove:cmd:g:a',
        'overlay:0',
        'refresh',
      ]);
      expect(host.environment()).toMatchObject({
        platform: process.platform,
        execPath: process.execPath,
        repoPath: null,
      });
    });
  });

  describe('fixtureEnvironment', () => {
    const base = {
      platform: 'darwin' as const,
      execPath: '/repo/node_modules/electron/dist/Electron',
      tmpDir: '/tmp',
      appPath: '/repo',
    };

    it('points a fixture at the checkout itself in a dev run', () => {
      expect(
        fixtureEnvironment({
          ...base,
          isPackaged: false,
          exists: (target) => target === path.join(base.appPath, '.git'),
        }),
      ).toEqual({
        platform: 'darwin',
        execPath: base.execPath,
        tmpDir: '/tmp',
        repoPath: '/repo',
      });
    });

    it('has no repository inside an installed app', () => {
      expect(
        fixtureEnvironment({ ...base, isPackaged: true, exists: () => true })
          .repoPath,
      ).toBeNull();
    });

    it('has none when the dev run is not a checkout', () => {
      expect(
        fixtureEnvironment({ ...base, isPackaged: false, exists: () => false })
          .repoPath,
      ).toBeNull();
    });
  });
});
