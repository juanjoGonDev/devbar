/**
 * `registerAppIpc` over recording fakes, shared by the app IPC suites: the
 * deps every handler needs, each overridable, plus setters for what the
 * dialogs and the disk answer next.
 */
import { registerAppIpc, type AppIpcDeps } from '../../src/main/ipc/app-ipc.js';
import { makeSettings, recordingIpc } from './main-fakes.js';
import type { ImportPayload } from '../../src/config-io.js';

export const preview = {
  groupsCount: 2,
  commandsCount: 3,
  actionsCount: 1,
  workflowsCount: 0,
  preScriptsCount: 0,
  hasGlobalSettings: true,
};

const payload = {
  version: 1,
  groups: [],
  globalSettings: {},
} as unknown as ImportPayload;

/** The config window's webContents: the only sender gh publishes for. */
export const CONFIG = { id: 'config' };

export function harness(
  overrides: Partial<AppIpcDeps> = {},
  { installable = true }: { installable?: boolean } = {},
) {
  const calls: string[] = [];
  const written: { path: string; contents: string }[] = [];
  const timers: (() => void)[] = [];
  let files = new Map<string, string>([['/in.json', JSON.stringify({ a: 1 })]]);
  let saveResult: { canceled: boolean; filePath?: string } = {
    canceled: false,
    filePath: '/out.json',
  };
  let openResult = { canceled: false, filePaths: ['/in.json'] };
  let folderResult = { canceled: false, filePaths: ['/chosen'] };
  let messageResponse = 1;
  let stopAll = { ok: true, failed: [] as string[] };
  let overlayActive = false;
  let validation: ReturnType<AppIpcDeps['configIo']['validateImportedConfig']> =
    {
      ok: true,
      payload,
    };
  const ipc = recordingIpc();
  registerAppIpc(ipc, {
    configStore: {
      exportConfig: () => ({ version: 1 }),
      replaceConfig: () => calls.push('replaceConfig'),
      writeImportBackup: () => '/backup.json',
      getGlobalSettings: () => makeSettings({ autostart: true }),
      groupsOverlayActive: () => overlayActive,
    },
    processManager: {
      stopAll: () => {
        calls.push('stopAll');
        return Promise.resolve(stopAll);
      },
    },
    configIo: {
      validateImportedConfig: () => validation,
      summarizeImport: () => preview,
    },
    files: {
      readText: (path) => {
        const contents = files.get(path);
        if (contents === undefined) throw new Error('ENOENT');
        return contents;
      },
      writeText: (path, contents) => written.push({ path, contents }),
    },
    dialogs: {
      save: () => Promise.resolve(saveResult),
      open: () => Promise.resolve(openResult),
      folder: (options) => {
        calls.push(`folder:${options.defaultPath ?? ''}`);
        return Promise.resolve(folderResult);
      },
      message: () => Promise.resolve({ response: messageResponse }),
    },
    updater: {
      status: () => ({
        available: null,
        staged: null,
        lastCheckAt: null,
        scheduledInstall: null,
        currentVersion: '1.2.0',
        phase: { state: 'idle' },
      }),
      runUpdateCheck: (options) => {
        calls.push(`check:${options?.manual === true}`);
        return Promise.resolve({});
      },
      applyUpdate: () => {
        calls.push('apply');
        return Promise.resolve({ ok: true });
      },
      copyInstallCommand: () => {
        calls.push('copyCommand');
        return Promise.resolve({ ok: true });
      },
      showDownloadedFile: () => {
        calls.push('showDownload');
        return { ok: false, error: 'no_file' };
      },
      canInstallStaged: () => installable,
      installStagedHeadless: (resume) => {
        calls.push(`installHeadless:${String(resume)}`);
        return Promise.resolve({ ok: true, quitting: true });
      },
      cancelScheduledInstall: () => calls.push('cancelSchedule'),
    },
    workflowRunner: { cancelAll: () => calls.push('cancelWorkflows') },
    expandTilde: (value) => value.replace('~', '/home/me'),
    syncRepoWatchers: () => calls.push('syncRepoWatchers'),
    applyAutostart: (enabled) => calls.push(`autostart:${enabled}`),
    broadcast: () => calls.push('broadcast'),
    fetchReleases: (limit) =>
      Promise.resolve([{ version: `${limit}` } as never]),
    releasesUrl: 'https://github.test/releases',
    iconBattery: { emojis: [] },
    devPanelAvailable: true,
    appVersion: () => '1.2.0',
    appQuit: () => calls.push('quit'),
    openNotificationSettings: () => Promise.resolve({ ok: true }),
    openExternal: (url) => calls.push(`external:${url}`),
    openExternalAsync: (url) => Promise.resolve(calls.push(`external:${url}`)),
    reportIssue: () => {
      calls.push('reportIssue');
      return Promise.resolve({
        url: 'https://github.test/issues/new?title=x',
        bodyIncluded: true,
      });
    },
    copyReport: () => {
      calls.push('copyReport');
      return Promise.resolve({ ok: true });
    },
    reportPreview: () => ({
      text: 'REPORT',
      errors: 2,
      warnings: 1,
      ghBody: 'REPORT',
      title: 'T',
    }),
    reportGhAvailable: () => Promise.resolve(true),
    problemReports: {
      subject: () => undefined,
      pending: () => [],
      settle: (id) => calls.push(`settle:${id}`),
    },
    isConfigWindowSender: (sender) => sender === CONFIG,
    setTimer: (fn) => timers.push(fn),
    newImportToken: () => 'tok',
    ...overrides,
  });
  return {
    ipc,
    calls,
    setOverlayActive: (value: boolean) => {
      overlayActive = value;
    },
    written,
    timers,
    setSave: (value: typeof saveResult) => {
      saveResult = value;
    },
    setOpen: (value: typeof openResult) => {
      openResult = value;
    },
    setFolder: (value: typeof folderResult) => {
      folderResult = value;
    },
    setMessage: (value: number) => {
      messageResponse = value;
    },
    setStopAll: (value: typeof stopAll) => {
      stopAll = value;
    },
    setValidation: (value: typeof validation) => {
      validation = value;
    },
    setFiles: (value: Map<string, string>) => {
      files = value;
    },
  };
}
