import { describe, expect, it } from 'vitest';
import {
  registerAllIpc,
  type RegisterAllDeps,
} from '../src/main/ipc/register-all.js';
import { makeSettings, recordingIpc } from './helpers/main-fakes.js';

function harness(
  overrides: Partial<RegisterAllDeps> = {},
  hostOverrides: Partial<RegisterAllDeps['host']> = {},
) {
  const calls: string[] = [];
  const host: RegisterAllDeps['host'] = {
    messageBox: () => Promise.resolve({ response: 0 }),
    messageBoxForSender: () => Promise.resolve({ response: 0 }),
    openDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
    saveDialog: () => Promise.resolve({ canceled: true }),
    folderDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
    files: { readText: () => '', writeText: () => undefined },
    fileSize: () => 10,
    readFile: () => Buffer.from('bytes'),
    decodeImage: () => {
      calls.push('decode');
      return {
        isEmpty: () => true,
        getSize: () => ({ width: 0, height: 0 }),
        resize: () => {
          throw new Error('unreachable');
        },
        toPNG: () => Buffer.from(''),
      };
    },
    applyAutostart: (enabled) => calls.push(`autostart:${enabled}`),
    spawnDetached: () => {
      calls.push('spawn');
      return { once: () => undefined, unref: () => undefined };
    },
    openExternal: (url) => calls.push(`external:${url}`),
    openExternalAsync: (url) => {
      calls.push(`externalAsync:${url}`);
      return Promise.resolve();
    },
    appVersion: () => '1.2.0',
    appQuit: () => calls.push('quit'),
    copyReport: () => Promise.resolve({ ok: true }),
    reportPreview: () => ({
      text: '',
      errors: 0,
      warnings: 0,
      ghBody: '',
      title: '',
    }),
    reportGhAvailable: () => Promise.resolve(false),
    reportIssue: () =>
      Promise.resolve({
        url: 'https://github.test/issues/new',
        bodyIncluded: true,
      }),
    platform: 'darwin',
    desktop: '',
    devPanelAvailable: false,
    ...hostOverrides,
  };
  const noop = () => undefined;
  const deps = {
    host,
    configStore: {
      listGroups: () => [],
      getGroup: () => null,
      getGlobalSettings: () => makeSettings(),
      getPipeline: () => ({ blocks: [], edges: [] }),
      exportConfig: () => ({}),
      replaceConfig: noop,
      writeImportBackup: () => '/backup.json',
      saveGroup: () => ({}),
      deleteGroup: noop,
      reorderGroups: () => [],
      saveCommand: () => null,
      deleteCommand: noop,
      reorderCommands: () => [],
      saveAction: () => null,
      deleteAction: noop,
      reorderActions: () => [],
      replacePipeline: () => ({ blocks: [], edges: [] }),
      savePreScript: () => null,
      deletePreScript: noop,
      reorderPreScripts: () => [],
      addSilencedPattern: () => null,
      removeSilencedPattern: () => null,
      setCommandSilence: () => null,
      setGroupSilence: () => null,
      saveGlobalSettings: () => makeSettings(),
    },
    processManager: {
      stop: () => Promise.resolve({ ok: true }),
      stopAll: () => Promise.resolve({ ok: true, failed: [] }),
      removeState: noop,
      recount: noop,
      start: () => ({ ok: true }),
      getState: () => ({}),
      resolveTarget: () => null,
      getLogs: () => [],
      getLogLimit: () => 0,
      getLogSeq: () => 0,
      listLogBuffers: () => [],
      clearLogs: () => true,
    },
    configIo: {
      validateImportedConfig: () => ({ ok: false, error: 'x' }),
      summarizeImport: () => ({}),
    },
    gitManager: {
      listBranches: () => Promise.resolve({}),
      currentBranch: () => Promise.resolve({}),
      switchBranch: () => Promise.resolve({ ok: true }),
    },
    workflowRunner: {
      run: () => Promise.resolve({}),
      stop: () => ({ ok: true }),
      cancelAll: () => calls.push('cancelWorkflows'),
      runStates: () => [],
      runState: () => null,
    },
    snapshots: {
      snapshotGroupStates: () => [],
      workflowEntries: () => {
        calls.push('workflowEntries');
        return [];
      },
    },
    confirms: {
      confirmIfNeeded: () => Promise.resolve(true),
      getContext: () => null,
      resolveConfirm: noop,
    },
    logWindows: {
      isSharedWindowSender: () => false,
      watchSingle: noop,
      watchScope: noop,
      isConfigWindowSender: () => false,
      watchConfigLog: noop,
      ensureLogsWindow: (id: string) => calls.push(`logs:${id}`),
      ensureLogsScopeWindow: () => ({}),
    },
    appWindows: {
      ensureConfigWindow: (options?: { goto?: string }) =>
        calls.push(`config:${options?.goto ?? ''}`),
      confirmCloseConfig: noop,
      ensureSilencedWindow: () => null,
    },
    notifications: {
      showBannerNotification: noop,
      closeNotificationWindow: noop,
      runNotificationAction: noop,
    },
    trayHost: {
      hideIfVisible: () => calls.push('hideTray'),
      hide: noop,
      popover: () => null,
      workAreaFor: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      trayIconBounds: () => null,
    },
    updater: {
      status: () => ({}),
      runUpdateCheck: () => Promise.resolve({}),
      applyUpdate: () => Promise.resolve({ ok: true }),
      installedBundleId: () => 'dev.devbar.app',
    },
    groupErrors: new Map<string, string | null>(),
    broadcast: () => calls.push('broadcast'),
    syncRepoWatchers: noop,
    expandTilde: (value: string) => value,
    repaintWindows: () => calls.push('repaint'),
    sendTheme: () => calls.push('theme'),
    sendSettings: () => calls.push('settings'),
    fetchReleases: () => Promise.resolve([]),
    releasesUrl: 'https://github.test/releases',
    iconBattery: {},
    customIconsChanged: () => calls.push('customIconsChanged'),
    remote: {
      status: () => {
        calls.push('remoteStatus');
        return {};
      },
    },
    mcp: {
      state: () => {
        calls.push('mcpState');
        return {};
      },
    },
    ...overrides,
  } as unknown as RegisterAllDeps;
  const ipc = recordingIpc();
  registerAllIpc(ipc, deps);
  return { ipc, calls };
}

describe('src/main/ipc/register-all.ts', () => {
  describe('registerAllIpc', () => {
    it('stands the whole surface up in one call', () => {
      const h = harness();
      // One representative channel from each handler module.
      expect(h.ipc.channels()).toEqual(
        expect.arrayContaining([
          'groups:list',
          'process:start',
          'logs:list',
          'window:openConfig',
          'updates:status',
          'remote:getStatus',
          'mcp:getState',
          'workflows:list',
        ]),
      );
      expect(h.ipc.channels().length).toBeGreaterThan(50);
    });

    it('opens the settings on Workflows and the logs, hiding the tray', () => {
      const h = harness();
      h.ipc.invoke('workflows:list');
      h.ipc.invoke('window:openConfig', 'workflows');
      h.ipc.invoke('workflows:openLog', {
        workflowId: 'w1',
        ref: { groupId: 'g', scriptId: 's' },
      });
      expect(h.calls).toEqual([
        'workflowEntries',
        'config:workflows',
        'hideTray',
        'logs:pre:g:s',
        'hideTray',
      ]);
    });

    it('registers no channel twice', () => {
      const channels = harness().ipc.channels();
      expect(new Set(channels).size).toBe(channels.length);
    });

    it('routes autostart through the host, not the app modules', () => {
      const h = harness();
      h.ipc.invoke('settings:save', { autostart: true });
      expect(h.calls).toContain('autostart:false');
    });

    it('wires the notification-settings flow to the host and the bundle id', async () => {
      const h = harness();
      await expect(
        h.ipc.invoke('app:openNotificationSettings'),
      ).resolves.toEqual({ ok: true });
      expect(h.calls.some((call) => call.startsWith('externalAsync:'))).toBe(
        true,
      );
    });

    it("hands the remote-control channels the app's remote control", () => {
      const h = harness();
      h.ipc.invoke('remote:getStatus');
      expect(h.calls).toContain('remoteStatus');
    });

    it("hands the MCP channels the app's MCP control", () => {
      const h = harness();
      h.ipc.invoke('mcp:getState');
      expect(h.calls).toContain('mcpState');
    });

    it('passes the dev-panel flag from the host through', () => {
      const h = harness();
      expect(h.ipc.invoke('app:isDev')).toBe(false);
    });

    it('routes a custom icon upload through the host dialog and decoder', async () => {
      const h = harness(
        {},
        {
          openDialog: () =>
            Promise.resolve({ canceled: false, filePaths: ['/pic.png'] }),
        },
      );
      await expect(h.ipc.invoke('customIcons:upload')).resolves.toEqual({
        ok: false,
        error: 'No se pudo leer la imagen (usa PNG, JPG o SVG)',
      });
      expect(h.calls).toContain('decode');
    });
  });
});
