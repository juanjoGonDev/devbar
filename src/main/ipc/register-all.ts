import os from 'node:os';
import { openNotificationSettings } from '../notification-settings.js';
import type { IpcRegistrar } from '../ipc-validators.js';
import { registerAppIpc, type AppIpcDeps } from './app-ipc.js';
import { registerConfigIpc, type ConfigIpcDeps } from './config-ipc.js';
import { registerIconsIpc, type IconsIpcDeps } from './icons-ipc.js';
import {
  pickCustomIcon,
  type CustomIconUploadDeps,
} from '../custom-icon-upload.js';
import { registerLogsIpc, type LogsIpcDeps } from './logs-ipc.js';
import { registerTerminalIpc, type TerminalIpcDeps } from './terminal-ipc.js';
import { registerMcpIpc, type McpIpcDeps } from './mcp-ipc.js';
import { registerPortsIpc, type PortsIpcDeps } from './ports-ipc.js';
import { registerRemoteIpc, type RemoteIpcDeps } from './remote-ipc.js';
import { registerRuntimeIpc, type RuntimeIpcDeps } from './runtime-ipc.js';
import { registerWindowIpc, type WindowIpcDeps } from './window-ipc.js';
import {
  registerWorkflowsIpc,
  type WorkflowsIpcDeps,
} from './workflows-ipc.js';

/**
 * One call that stands the whole IPC surface up. The handler modules each
 * declare the narrow slice they need; this is where the app's collaborators and
 * its Electron host are matched to those slices, so `main.ts` hands over one
 * object and nothing has to repeat the adapter plumbing once per module.
 */

interface IpcHost {
  messageBox: AppIpcDeps['dialogs']['message'];
  messageBoxForSender: WindowIpcDeps['showMessageBoxForSender'];
  openDialog: AppIpcDeps['dialogs']['open'];
  saveDialog: AppIpcDeps['dialogs']['save'];
  folderDialog: AppIpcDeps['dialogs']['folder'];
  files: AppIpcDeps['files'];
  /** Raw file access and `nativeImage` for custom icon uploads. */
  fileSize: CustomIconUploadDeps['fileSize'];
  readFile: CustomIconUploadDeps['readFile'];
  decodeImage: CustomIconUploadDeps['decodeImage'];
  applyAutostart: (enabled: boolean) => void;
  spawnDetached: Parameters<
    typeof openNotificationSettings
  >[0]['spawnDetached'];
  openExternal: (url: string) => void;
  openExternalAsync: (url: string) => Promise<unknown>;
  appVersion: () => string;
  appQuit: () => void;
  reportIssue: AppIpcDeps['reportIssue'];
  copyReport: AppIpcDeps['copyReport'];
  reportPreview: AppIpcDeps['reportPreview'];
  reportGhAvailable: AppIpcDeps['reportGhAvailable'];
  platform: NodeJS.Platform;
  /** XDG_CURRENT_DESKTOP, which names the Linux settings tool to launch. */
  desktop: string;
  devPanelAvailable: boolean;
}

export interface RegisterAllDeps {
  host: IpcHost;
  configStore: ConfigIpcDeps['configStore'] &
    RuntimeIpcDeps['configStore'] &
    LogsIpcDeps['configStore'] &
    AppIpcDeps['configStore'] &
    IconsIpcDeps['configStore'] &
    WorkflowsIpcDeps['configStore'];
  processManager: ConfigIpcDeps['processManager'] &
    RuntimeIpcDeps['processManager'] &
    LogsIpcDeps['processManager'] &
    TerminalIpcDeps['processManager'] &
    AppIpcDeps['processManager'];
  configIo: AppIpcDeps['configIo'];
  gitManager: RuntimeIpcDeps['gitManager'];
  branchesChanged: RuntimeIpcDeps['branchesChanged'];
  workflowRunner: RuntimeIpcDeps['workflowRunner'] &
    WorkflowsIpcDeps['workflowRunner'] &
    AppIpcDeps['workflowRunner'];
  snapshots: ConfigIpcDeps['snapshots'] & {
    workflowEntries: WorkflowsIpcDeps['workflowEntries'];
  };
  confirms: RuntimeIpcDeps['confirms'];
  logWindows: LogsIpcDeps['logWindows'] &
    WindowIpcDeps['logWindows'] &
    TerminalIpcDeps['logWindows'];
  appWindows: WindowIpcDeps['appWindows'];
  notifications: WindowIpcDeps['notifications'];
  trayHost: WindowIpcDeps['trayHost'];
  updater: AppIpcDeps['updater'] & { installedBundleId: () => string | null };
  groupErrors: Map<string, string | null>;
  broadcast: () => void;
  syncRepoWatchers: () => void;
  expandTilde: (value: string) => string;
  repaintWindows: () => void;
  sendTheme: ConfigIpcDeps['sendTheme'];
  sendSettings: ConfigIpcDeps['sendSettings'];
  fetchReleases: AppIpcDeps['fetchReleases'];
  releasesUrl: string;
  iconBattery: unknown;
  customIconsChanged: IconsIpcDeps['customIconsChanged'];
  remote: RemoteIpcDeps['remote'];
  mcp: McpIpcDeps['mcp'];
  portsOf: PortsIpcDeps['portsOf'];
  problemReports: AppIpcDeps['problemReports'];
}

export function registerAllIpc(ipc: IpcRegistrar, deps: RegisterAllDeps): void {
  const { host } = deps;
  registerConfigIpc(ipc, {
    ...deps,
    applyAutostart: host.applyAutostart,
    refreshWindowBackgrounds: deps.repaintWindows,
  });
  registerRuntimeIpc(ipc, deps);
  registerWorkflowsIpc(ipc, {
    configStore: deps.configStore,
    workflowRunner: deps.workflowRunner,
    workflowEntries: () => deps.snapshots.workflowEntries(),
    broadcast: deps.broadcast,
    openLogs: (processId) => {
      deps.logWindows.ensureLogsWindow(processId);
      deps.trayHost.hideIfVisible();
    },
  });
  registerLogsIpc(ipc, deps);
  registerTerminalIpc(ipc, { ...deps, openExternal: host.openExternal });
  registerWindowIpc(ipc, {
    ...deps,
    showMessageBoxForSender: host.messageBoxForSender,
  });
  registerIconsIpc(ipc, {
    configStore: deps.configStore,
    pickCustomIcon: () =>
      pickCustomIcon({
        openDialog: host.openDialog,
        fileSize: host.fileSize,
        readFile: host.readFile,
        decodeImage: host.decodeImage,
      }),
    confirm: host.messageBox,
    customIconsChanged: deps.customIconsChanged,
  });
  registerRemoteIpc(ipc, deps);
  registerMcpIpc(ipc, deps);
  registerPortsIpc(ipc, {
    configStore: deps.configStore,
    portsOf: deps.portsOf,
    openExternal: host.openExternal,
    machineHostname: () => os.hostname() || null,
  });
  registerAppIpc(ipc, {
    ...deps,
    files: host.files,
    dialogs: {
      save: host.saveDialog,
      open: host.openDialog,
      folder: host.folderDialog,
      message: host.messageBox,
    },
    applyAutostart: host.applyAutostart,
    devPanelAvailable: host.devPanelAvailable,
    appVersion: host.appVersion,
    appQuit: host.appQuit,
    reportIssue: host.reportIssue,
    copyReport: host.copyReport,
    reportPreview: host.reportPreview,
    reportGhAvailable: host.reportGhAvailable,
    isConfigWindowSender: (sender) =>
      deps.logWindows.isConfigWindowSender(sender),
    openExternal: host.openExternal,
    openExternalAsync: host.openExternalAsync,
    openNotificationSettings: () =>
      openNotificationSettings({
        platform: host.platform,
        desktop: host.desktop,
        bundleId: deps.updater.installedBundleId,
        openExternal: host.openExternalAsync,
        spawnDetached: host.spawnDetached,
      }),
  });
}
