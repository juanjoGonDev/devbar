import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Notification,
  powerMonitor,
  Tray,
} from 'electron';
import { menubar, type Menubar } from 'menubar';
import { appHome } from './app-paths.js';
import * as configStore from './config-store.js';
import * as configIo from './config-io.js';
import * as gitManager from './git-manager.js';
import * as logger from './logger.js';
import { attachProductionSampling } from './main/resource-monitor.js';
import * as selfUpdate from './self-update.js';
import * as trayIcon from './tray-icon.js';
import * as updateCheck from './update-check.js';
import { ProcessManager } from './process-manager.js';
import * as sessionState from './session-resume.js';
import { isMac, platformLabel } from './platform.js';
import { loadShellPath, expandTilde } from './path-helper.js';
import { RepoWatcher } from './repo-watcher.js';
import { createWorkflowRunner } from './workflow-runner.js';
import { ICON_BATTERY } from './icon-battery.js';
import { withSpanishSearch } from './icon-search.js';
import { createAppWindows } from './main/app-windows.js';
import { createConfirmQueue } from './main/confirm-queue.js';
import { startMainDiagnostics } from './main/crash-reporting.js';
import { createFixtureHost, registerDevPanel } from './main/dev-panel.js';
import { downloadFile } from './main/download-file.js';
import { createElectronHost, settleDisplay } from './main/electron-host.js';
import { setupMenubar, wireProcessEvents } from './main/lifecycle.js';
import { createLogWindows } from './main/log-windows.js';
import { createNotifications } from './main/notification-banner.js';
import {
  anyAppWindowOpen,
  applyDockVisibility,
  createWindowRegistry,
  refreshWindowBackgrounds,
  sendToRenderers,
  settingsPushes,
} from './main/renderer-bus.js';
import { remoteControlFor } from './main/remote/remote-wiring.js';
import { mcpFor, withMcpShutdown } from './main/mcp/mcp-wiring.js';
import { createScheduleRunner } from './main/schedule-runner.js';
import { createShutdownController, routeExits } from './main/shutdown.js';
import { isSmokeMode, runSmokeMode } from './main/smoke-mode.js';
import { createStartup } from './main/startup.js';
import { createStateSnapshots } from './main/state-snapshot.js';
import { createTrayController, linuxRebuildPieces } from './main/tray.js';
import { buildTrayContextMenu } from './main/tray-view.js';
import { createTrayHost } from './main/tray-host.js';
import { createUpdater } from './main/updater.js';
import { workflowFeedback } from './main/workflow-wiring.js';
import { registerAllIpc } from './main/ipc/register-all.js';
import { createPortRegistry } from './ports/port-registry.js';
import { attachPortDetection } from './main/port-wiring.js';

/**
 * Wiring only. Every decision this process makes lives under `src/main/`; what
 * is left here is the composition root that connects those modules to the
 * Electron host, plus the app lifecycle that starts them.
 */
const UPDATE_REPO = { owner: 'juanjoGonDev', repo: 'devbar' };
const SMOKE_MODE = isSmokeMode(process.argv, process.env);
const SMOKE_MARKER_PATH = path.join(os.tmpdir(), 'devbar-smoke-ok');

// Keep the app identity consistent across platforms. macOS already gets
// "DevBar" from the bundle (CFBundleName); Windows and Linux would fall back to
// the package.json `name` ("devbar"). The pin moves the name (and, on Windows,
// the default paths); on Linux the XDG directory is resolved at process start,
// so the data locations are pinned explicitly in app-paths.ts instead.
if (app.isPackaged) app.name = 'DevBar';

// Wayland → XWayland relaunch first (see linux-display-backend.ts): the
// short-lived process neither spawns the login shell nor takes the lock.
const relaunching = settleDisplay();
if (!relaunching) loadShellPath();
const isPrimary = !relaunching && app.requestSingleInstanceLock();
const processManager = new ProcessManager(configStore);
const repoWatcher = new RepoWatcher();
/** Group-level transient errors (not persisted). */
const groupErrors = new Map<string, string | null>();
// Created in whenReady (it needs the app-data dir); null until then.
let sessionResume: sessionState.SessionResumeTracker | null = null;
let menuBar: Menubar | null = null;

const registry = createWindowRegistry(() => menuBar?.window ?? null);
const host = createElectronHost({
  dirname: path.dirname(fileURLToPath(import.meta.url)),
  themePreference: () => configStore.getGlobalSettings().theme,
  dialogOwner: () =>
    (registry.config as BrowserWindow | null) ??
    menuBar?.window ??
    BrowserWindow.getFocusedWindow(),
});

// File logger (main console now; each BrowserWindow's console is hooked
// when it is created) plus the crash hooks that write through it, and
// resource samples in app.log (fans-spin-up reports need numbers). Primary
// only: a second instance would rotate the running one's app.log away.
if (isPrimary) startMainDiagnostics(host);
if (isPrimary) attachProductionSampling(host, () => app.getAppMetrics());

// ─────────────────────── Composition root ────────────────────────────

const workflowRunner = createWorkflowRunner({
  // The busy check (`getState`) needs the real instance, never a copy.
  processManager,
  configStore,
  broadcastUpdate: () => broadcast(),
  onRunState: (state) => sendToRenderers(registry, 'workflows:runState', state),
  onBlockComplete: (event) => startup.onWorkflowBlockComplete(event),
  ...workflowFeedback({
    toast: (kind, message) => toast(kind, message),
    notify: (title, body) =>
      notifications.showCompletionNotification(title, body),
    confirm: (script) => confirms.confirmInteractive(script, null),
    bootReportsStartupFailure: () => !startup.shouldShowGenericFailureToast(),
    totalScripts: (id) => workflowRunner.runState(id)?.totalScripts ?? 0,
  }),
  confirmScript: (script, group) => confirms.confirmScript(script, group),
  cancelConfirm: () => confirms.cancelConfirm(),
});

// Detected ports per running command; detection feeds it, broadcasts read it.
const ports = createPortRegistry(() => broadcast());
attachPortDetection(processManager, ports);

const snapshots = createStateSnapshots({
  configStore,
  processManager,
  workflowRunner,
  groupErrors,
  portsOf: ports.portsOf,
});

function broadcast(): void {
  const payload = snapshots.snapshotGroupStates();
  sendToRenderers(registry, 'groups:update', payload);
  sendToRenderers(registry, 'workflows:update', snapshots.workflowEntries());
  tray.updateTitle(payload);
}
const toast = (kind: string, message: string): void =>
  sendToRenderers(registry, 'groups:toast', { kind, message });
/**
 * One way in for "this repo's branch list is stale", shared by the repo
 * watcher and the background remote refresh, so both reach the renderers
 * through the same channel.
 */
const branchesChanged = (repoPath: string): void =>
  sendToRenderers(registry, 'branches:changed', { path: repoPath });
const repaintWindows = (): void =>
  refreshWindowBackgrounds(registry, host.background());

const trayContextMenu = (): ReturnType<typeof Menu.buildFromTemplate> =>
  buildTrayContextMenu({
    availableUpdate: () => updater.available(),
    stagedUpdate: () => updater.staged(),
    logWindows: () => [...registry.logs.entries()],
    updatePhase: () => updater.status().phase,
    onApplyUpdate: () => void updater.applyUpdateAndReport(),
    onOpenConfig: () => appWindows.ensureConfigWindow(),
  });

const tray = createTrayController({
  loadIcon: trayIcon.loadIcon,
  isMac,
  hasUpdate: () => updater.available() !== null,
  ...linuxRebuildPieces(
    Tray,
    trayContextMenu,
    process.platform,
    process.env.XDG_CURRENT_DESKTOP ?? '',
  ),
});

const confirms = createConfirmQueue({
  openWindow: (token) => appWindows.ensurePrescriptConfirmWindow(token),
  logo: host.confirmLogo,
  running: () => sessionState.runningSet(processManager, workflowRunner),
});

const chrome = {
  registry,
  createWindow: host.createWindow,
  rendererFile: host.rendererFile,
  preloadPath: host.preloadPath,
  windowIcon: host.windowIcon,
  background: host.background,
  workArea: host.workArea,
  focusApp: host.focusApp,
  attachConsole: logger.attachWindowConsole,
  onWindowsChanged: () =>
    applyDockVisibility(isMac ? app.dock : null, anyAppWindowOpen(registry)),
  isMac,
};

const logWindows = createLogWindows({
  ...chrome,
  resolveTargetName: (processId) =>
    processManager.resolveTarget(processId)?.target.name ?? processId,
});

const appWindows = createAppWindows({
  ...chrome,
  platformLabel,
  commandName: (groupId, commandId) =>
    configStore.getGroup(groupId)?.commands?.find((c) => c.id === commandId)
      ?.name ?? null,
  onConfirmWindowClosed: (token, failure) =>
    confirms.windowClosed(token, failure),
  onConfigClosed: () => remote.cancelPairing(),
});

const notifications = createNotifications({
  ...chrome,
  createNotification: (options) => new Notification(options),
  notificationsSupported: () => Notification.isSupported(),
  notifySuccessEnabled: () => configStore.getGlobalSettings().notifySuccess,
  openConfig: (goto) => appWindows.ensureConfigWindow({ goto }),
  applyUpdate: () => void updater.applyUpdateAndReport(),
  platform: process.platform,
  onNotice: (notice) => remote.notice(notice),
});

const updater = createUpdater({
  ...selfUpdate,
  ...updateCheck,
  ...host,
  downloadFile,
  repo: UPDATE_REPO,
  send: (channel, payload) => sendToRenderers(registry, channel, payload),
  refreshTrayIcon: tray.refreshIcon,
  showBannerNotification: notifications.showBannerNotification,
  toast,
  markUpdateExit: (resume) => shutdown.markUpdateExit(resume),
  quitAfter: (ms) => setTimeout(() => app.quit(), ms),
  configFocused: () =>
    Boolean(registry.config && (registry.config as BrowserWindow).isFocused()),
  autoUpdate: () => configStore.getGlobalSettings().autoUpdate,
  confirmInstall: confirms.confirmInstall,
  installSchedule: configStore,
});

const startup = createStartup({
  processManager,
  configStore,
  workflowRunner,
  consumeSnapshot: (g, w) => sessionState.consumeSnapshot(appHome(), g, w),
  broadcastToast: toast,
  showCompletionNotification: notifications.showCompletionNotification,
  wasOpenedAtLogin: host.wasOpenedAtLogin,
  // DEVBAR_FORCE_LOGIN=1 forces the "opened at login" path — for testing the
  // boot auto-run flow without rebooting.
  forceLogin: process.env.DEVBAR_FORCE_LOGIN === '1',
});

const schedules = createScheduleRunner({
  configStore,
  processManager,
  confirmIfNeeded: (target, group) => confirms.confirmIfNeeded(target, group),
  broadcast,
  workflowRunner,
});

// `sync` expands each `~` and ignores blanks and repeats itself.
const syncRepoWatchers = (): void =>
  repoWatcher.sync(configStore.listGroups().map((group) => group.path));

/** What the IPC handlers, «Control remoto» and the MCP server drive. */
const wiring = {
  host,
  configStore,
  processManager,
  gitManager,
  branchesChanged,
  workflowRunner,
  snapshots,
  confirms,
  updater,
  groupErrors,
  broadcast,
  repaintWindows,
  registry,
  syncRepoWatchers,
  ...settingsPushes(registry),
};

// «Control remoto»: the LAN server for linked phones, off unless enabled.
const remote = remoteControlFor({ ...wiring, notifications });
// MCP: the local endpoint AI assistants connect through, off unless enabled.
const mcp = mcpFor({ ...wiring, appWindows });

const shutdown = createShutdownController({
  isPrimary,
  smokeMode: SMOKE_MODE,
  repoWatcher,
  remoteServer: withMcpShutdown(remote, mcp),
  workflowRunner,
  processManager,
  sessionResume: () => sessionResume,
  runningSet: () => sessionState.runningSet(processManager, workflowRunner),
  releaseConfigCloseGuard: appWindows.releaseConfigCloseGuard,
  stopUpdates: () => updater.stop(),
  appQuit: () => app.quit(),
  processExit: (code) => process.exit(code),
});

const trayHost = createTrayHost(() => menuBar, host, configStore);

// Presence of the files IS the switch, rather than `!app.isPackaged`. A normal
// build strips src/dev and renderer/dev, so this is off; a build made with
// DEVBAR_DEV_PANEL=1 keeps them, which is how the panel can be exercised inside
// a REAL installed bundle — the only place notifications and the updater behave
// for real.
const devHooks = {
  currentVersion: host.appVersion,
  setSimulatedUpdate: updater.setSimulatedUpdate,
  setSimulatedTrayColor: tray.setSimulatedColor,
  setSimulatedTrayCount: tray.setSimulatedCount,
  applyTrayTitleCount: (count: number | null) => {
    if (isMac && menuBar?.tray) menuBar.tray.setTitle(count ? ` ${count}` : '');
  },
  refreshTrayIcon: tray.refreshIcon,
  broadcastUpdateStatus: updater.broadcastStatus,
  showBanner: notifications.showBannerNotification,
  showFallbackBanner: notifications.showCustomBanner,
  showCompletionNotification: notifications.showCompletionNotification,
  confirms,
  toast,
  installedBundle: selfUpdate.installedAppPath,
  updatesDir: host.updatesDir,
  stageFromZip: updater.stageFromZip,
  removeFile: host.removeFile,
  stagedVersion: () => updater.staged()?.version ?? null,
  pruneStagedUpdates: updater.pruneStagedUpdates,
  fixtures: createFixtureHost({
    app,
    pathExists: host.pathExists,
    setOverlay: configStore.setGroupsOverlay,
    listWorkflows: configStore.listWorkflows,
    workflowRunner,
    processManager,
    refresh: () => {
      syncRepoWatchers();
      broadcast();
    },
  }),
};

function registerIpc(): void {
  registerAllIpc(mcp.tapIpc(ipcMain), {
    ...host,
    ...wiring,
    configIo,
    logWindows,
    appWindows,
    notifications,
    trayHost,
    expandTilde,
    fetchReleases: (limit) =>
      updateCheck.fetchReleases({ ...UPDATE_REPO, limit }),
    releasesUrl: `https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases`,
    iconBattery: withSpanishSearch(ICON_BATTERY),
    customIconsChanged: (icons) =>
      sendToRenderers(registry, 'customIcons:changed', icons),
    remote,
    mcp,
    portsOf: ports.portsOf,
  });
  registerDevPanel(
    host.devPanelAvailable,
    devHooks,
    () => import('./dev/dev-ipc.js'),
  );
}

/**
 * Work that only makes sense once the tray exists: the 300 ms delay lets the
 * renderer paint its initial empty state before boot auto-start floods it, and
 * the schedule loop is aligned to the wall-clock minute so a 13:02 schedule
 * fires at ~13:02:00 rather than up to 59 s late. «Control remoto» starts
 * here too, never awaited: opening its LAN server must not hold back the
 * tray popover.
 */
function scheduleBootWork(): void {
  void Promise.all([remote.startIfEnabled(), mcp.startIfEnabled()]);
  setTimeout(() => void startup.autoStartAllMarkedCommands(), 300);
  setTimeout(() => void schedules.checkSchedules(new Date()), 1000);
  schedules.startScheduleLoop();
  powerMonitor.on('resume', () => void schedules.checkSchedules(new Date()));
  void updater.runUpdateCheck();
  updater.startCheckLoop(powerMonitor);
}

// ─────────────────────── App lifecycle ───────────────────────────────

// Single-instance lock. DevBar is a menubar app backed by one electron-store
// file; a second launch (e.g. login item + manual open) would spawn a duelling
// tray icon writing the same store. The second instance focuses config on the
// primary and exits. `isPrimary` also guards the ready handlers, since a second
// instance may still emit 'ready' before app.quit() takes effect.
if (!isPrimary) {
  app.quit();
} else {
  app.on('second-instance', () => appWindows.ensureConfigWindow());
}

app.on('ready', () => {
  if (!isPrimary) return;
  if (isMac && app.dock) {
    app.dock.hide();
    chrome.onWindowsChanged();
  }
});

app.whenReady().then(() => {
  if (!isPrimary) return;
  registerIpc();
  // Smoke mode must not touch the user's auto-start registration on a CI host.
  if (!SMOKE_MODE)
    host.applyAutostart(configStore.getGlobalSettings().autostart);
  wireProcessEvents({
    processManager,
    repoWatcher,
    broadcast,
    toast,
    broadcastLog: logWindows.broadcastLog,
    branchesChanged,
    claimScheduledAction: schedules.claimScheduledAction,
    showCompletionNotification: notifications.showCompletionNotification,
    // Keep the snapshot's running set current (debounced, and a no-op when the
    // set is unchanged). Never track DURING shutdown: stopAll() emits 'change'
    // for each service as it stops, and a re-armed 'live' write after flush()
    // would overwrite the authoritative kill/update snapshot.
    // Nor while a logoff notice stands (no tracker at all in smoke mode).
    trackResume: () => {
      if (shutdown.phase() !== 'idle' || shutdown.noticePending()) return;
      sessionResume?.track(processManager.runningCommandIds());
    },
  });
  syncRepoWatchers();

  if (!SMOKE_MODE) {
    sessionResume = new sessionState.SessionResumeTracker(appHome());
    startup.resumeSavedServices();
  }

  trayIcon.preload();

  if (SMOKE_MODE) {
    runSmokeMode({
      ...selfUpdate,
      ...host,
      argv: process.argv,
      env: process.env,
      platform: process.platform,
      pid: process.pid,
      version: host.appVersion,
      removeMarker: () => host.removeFile(SMOKE_MARKER_PATH),
      writeMarker: (contents) => host.writeFile(SMOKE_MARKER_PATH, contents),
      createTray: () => new Tray(trayIcon.defaultIcon()),
      exit: (code) => app.exit(code),
      setTimer: (fn, ms) => setTimeout(fn, ms),
    });
    return;
  }

  menuBar = setupMenubar({
    ...host,
    createMenubar: menubar,
    trayIndexUrl: `file://${host.rendererFile('tray.html')}`,
    defaultIcon: trayIcon.defaultIcon,
    attachTray: tray.attach,
    attachConsole: logger.attachWindowConsole,
    buildContextMenu: trayContextMenu,
    broadcast,
    refreshTrayIcon: tray.refreshIcon,
    invalidateTrayIconCache: trayIcon.invalidateCache,
    repaintWindows,
    scheduleBootWork,
    pinnedPopover: trayHost.pinned,
  });
});

app.on('window-all-closed', () => {
  // Keep the menubar app alive; Electron only quits automatically when no
  // listener is registered for this event.
});

routeExits(shutdown, { app, process, powerMonitor });
