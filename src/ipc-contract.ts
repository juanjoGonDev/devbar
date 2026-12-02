import type {
  Action,
  Command,
  DetectedPort,
  GlobalSettings,
  Group,
  LogEntry,
  PreScript,
  ProcessStatus,
  ReleaseSummary,
  SilencedPatterns,
  ThemePreference,
} from './domain-types.js';
import type { SimpleResult } from './ipc-contract/simple-result.js';
import type { UpdatesApi } from './ipc-contract/updates-api.js';
import type { CustomIconsApi } from './ipc-contract/custom-icons-api.js';
import type { RemoteApi } from './ipc-contract/remote-api.js';
import type { WorkflowsApi } from './ipc-contract/workflows-api.js';
import type { McpApi } from './ipc-contract/mcp-api.js';
import type { LogListGroup } from './ipc-contract/logs-list.js';

export type { UpdatePhase } from './update-phase-types.js';
export type { UpdateStatus } from './ipc-contract/updates-api.js';
export type { LogListGroup, LogListItem } from './ipc-contract/logs-list.js';
export type {
  CustomIconAddResult,
  CustomIconUploadResult,
} from './ipc-contract/custom-icons-api.js';
export type {
  WorkflowBlockRunState,
  WorkflowEntry,
  WorkflowNodeStatus,
  WorkflowRunState,
  WorkflowScriptRunState,
} from './ipc-contract/workflows-api.js';
export type SilenceLevel = 'warn' | 'error';
/** A settings section the tray can open the settings window on. */
export type ConfigSection = 'workflows' | 'groups';
export type TrayColor = 'stopped' | 'running' | 'warn' | 'error';
export interface CommandRuntimeState {
  commandId: string;
  processId: string;
  status: ProcessStatus;
  warnCount: number;
  errorCount: number;
  lastError: string | null;
  startedAt: number | null;
  color: TrayColor;
  muteWarn: boolean;
  muteErr: boolean;
  /** Detected listening ports, primary first; [] when none or not running. */
  ports: DetectedPort[];
}
export interface ActionRuntimeState {
  actionId: string;
  processId: string;
  status: ProcessStatus | 'idle';
  lastExitCode: number | null;
  lastFinishedAt: number | null;
  startedAt: number | null;
}
export interface GroupState {
  groupId: string;
  group: Group;
  currentBranch: string | null;
  color: TrayColor;
  commands: CommandRuntimeState[];
  actions: ActionRuntimeState[];
  lastError: string | null;
}
export type LogsTarget =
  | { kind: 'command'; group: Group; target: Command }
  | { kind: 'action'; group: Group; target: Action }
  | { kind: 'prescript'; group: Group; target: PreScript }
  | { kind: 'unknown'; group: null; target: { name: string } };
export interface LogsSnapshot {
  target: LogsTarget;
  lines: LogEntry[];
  /** What main actually retains for this target, frozen at start. */
  logLimit: number;
  /** How far the buffer's count had got — the snapshot/stream boundary. */
  seq: number;
  commandState: { status: ProcessStatus; startedAt: number | null };
}
/** A log line that knows which service in the group produced it. */
export type SourcedLogEntry = LogEntry & { srcId: string };
/** One source in a merged stream, and the group it belongs to. */
export interface LogSource {
  id: string;
  name: string;
  groupId: string;
  groupName: string;
}
/** Several services merged into a single chronological stream. */
interface GroupLogsSnapshot {
  groupName: string;
  sources: LogSource[];
  lines: SourcedLogEntry[];
  /** Per source, how far its count had got — the snapshot/stream boundary. */
  seqs: Record<string, number>;
}
/** One pickable icon: a Lucide name (what Group/Command/Action.icon store)
 *  and the search tags it is found by. */
export interface IconBatteryItem {
  name: string;
  tags: readonly string[];
  /** Spanish search terms, added by main from src/icon-search-es.ts. */
  es?: readonly string[];
  /** The name, translated word by word — the picker's tooltip. */
  esName?: string;
}
export interface ImportPreview {
  groupsCount: number;
  commandsCount: number;
  actionsCount: number;
  workflowsCount: number;
  preScriptsCount: number;
  hasGlobalSettings: boolean;
}
/** Where the report a notice opened came from: an error DevBar recorded,
 *  or an assistant, by the name the user approved it under. */
export type ReportOrigin =
  { kind: 'error' } | { kind: 'assistant'; client: string };

/** A report a «… ha detectado …» notice offered that the user has neither
 *  sent nor dismissed yet: the tray lists them until then. */
export interface PendingReport {
  id: string;
  origin: ReportOrigin;
  /** The error's first line, redacted; empty for an assistant's report. */
  detail: string;
}

export interface PrescriptConfirmContext {
  name: string;
  command: string;
  secs: number | null;
  onTimeout: 'confirm' | 'cancel';
  logo: string | null;
  /** The script's own group — `null` only for the dev-panel's simulated
   * trigger, which has no real group behind it. Two groups can each define a
   * script with the same name, so the group is shown as a qualifier next to
   * the script name it belongs to. */
  groupName: string | null;
  /** Wording for a modal that is not a script (installing an update): the
   *  title, a line of text in place of the command, and both buttons. */
  title?: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Offers «Posponer…»: a second view picks when to install the update,
   *  answered as `later` with that time. */
  postpone?: boolean;
  /** An update install: how many services, actions and workflow runs
   *  «Volver a iniciar lo que esté en marcha» would bring back. */
  resumeCounts?: { services: number; actions: number; workflows: number };
  /** The names of those actions and workflows, for the same hint. */
  resumeNames?: string[];
  /** Only a click says yes: the modal takes focus while the user may be
   *  typing elsewhere, and a stray Enter must not restart DevBar. */
  clickToConfirm?: boolean;
}
interface ChangelogPayload {
  releases: ReleaseSummary[];
  repoUrl: string;
}
interface SilencedCommandPayload {
  ok: boolean;
  error?: string | undefined;
  group?: { id: string; name: string } | undefined;
  command?:
    | { id: string; name: string; silencedPatterns: SilencedPatterns }
    | undefined;
}
interface BranchListResult {
  ok: boolean;
  branches?: string[] | undefined;
  error?: string | undefined;
  /** False when the group's path is not a git repository. */
  isRepo?: boolean | undefined;
}
interface BranchResult {
  ok: boolean;
  branch?: string | undefined;
  error?: string | undefined;
}
interface ProcessResult {
  ok: boolean;
  error?: string | undefined;
  cancelled?: boolean | undefined;
  processId?: string | undefined;
}
interface ExportResult {
  ok: boolean;
  path?: string | undefined;
  error?: string | undefined;
  canceled?: boolean | undefined;
}
interface ImportResult {
  ok: boolean;
  token?: string | undefined;
  preview?: ImportPreview | undefined;
  path?: string | undefined;
  error?: string | undefined;
  canceled?: boolean | undefined;
}
interface ApplyImportResult {
  ok: boolean;
  backupPath?: string | undefined;
  error?: string | undefined;
}

/**
 * Simulation hooks for events that are painful to reproduce by hand. The
 * invokers always exist; the handlers behind them ship only when the dev panel
 * does — any dev run, or a `DEVBAR_DEV_PANEL=1` package — so each call rejects
 * in a normal build.
 */
interface DevSimulationApi {
  simulateUpdate(
    version?: string,
  ): Promise<{ ok: true; version: string } | { ok: false; error: string }>;
  /** The real thing: builds a bundle one minor up and stages it for install. */
  simulateRealUpdate(): Promise<{
    ok: boolean;
    version?: string;
    error?: string;
  }>;
  /** The «Reiniciar e instalar» prompt alone, with nothing staged. */
  simulateInstallPrompt(): Promise<{ ok: boolean; version: string }>;
  clearUpdate(): Promise<SimpleResult>;
  simulateTrayColor(color: TrayColor | null): Promise<SimpleResult>;
  simulateTrayCount(count: number | null): Promise<SimpleResult>;
  simulateBanner(withCta: boolean): Promise<SimpleResult>;
  simulateFallbackBanner(withCta: boolean): Promise<SimpleResult>;
  simulateSuccess(): Promise<SimpleResult>;
  simulatePrescriptConfirm(): Promise<SimpleResult>;
  simulateToast(kind: 'ok' | 'error'): Promise<SimpleResult>;
  /** Whether the "Grupos de prueba" are shown, and how many copies. */
  fixtureGroupsStatus(): Promise<FixtureGroupsStatus>;
  /** Shows `repeat` copies of the test groups instead of the real ones, or
   *  (off) stops their processes and brings the real groups back. */
  setFixtureGroups(
    on: boolean,
    repeat: number,
  ): Promise<FixtureGroupsStatus & { ok: boolean; error?: string }>;
}

interface FixtureGroupsStatus {
  active: boolean;
  repeat: number;
}

export interface DevBarApi
  extends UpdatesApi, CustomIconsApi, RemoteApi, WorkflowsApi, McpApi {
  listGroups(): Promise<Group[]>;
  getGroupStates(): Promise<GroupState[]>;
  saveGroup(
    groupData: unknown,
  ): Promise<Group & { _autoStartEnforced: boolean }>;
  deleteGroup(groupId: string): Promise<SimpleResult>;
  reorderGroups(groupIds: string[]): Promise<SimpleResult>;
  saveCommand(groupId: string, commandData: unknown): Promise<Command | null>;
  deleteCommand(groupId: string, commandId: string): Promise<SimpleResult>;
  reorderCommands(groupId: string, commandIds: string[]): Promise<SimpleResult>;
  setCommandAutoStart(
    groupId: string,
    commandId: string,
    enabled: boolean,
  ): Promise<SimpleResult>;
  saveAction(groupId: string, actionData: unknown): Promise<Action | null>;
  deleteAction(groupId: string, actionId: string): Promise<SimpleResult>;
  reorderActions(groupId: string, actionIds: string[]): Promise<SimpleResult>;
  runAction(groupId: string, actionId: string): Promise<ProcessResult>;
  startProcess(processId: string): Promise<ProcessResult>;
  stopProcess(processId: string): Promise<ProcessResult>;
  /**
   * Opens a command's link in the browser: `port` opens that detected port,
   * otherwise the command's `link` decides (auto: primary web port + path;
   * custom: its URL). Only http(s) URLs on this machine or the LAN open.
   */
  openPort(
    groupId: string,
    commandId: string,
    port?: number,
  ): Promise<{ ok: boolean; error?: string }>;
  listBranches(groupId: string): Promise<BranchListResult>;
  currentBranch(groupId: string): Promise<BranchResult>;
  switchBranch(groupId: string, branch: string): Promise<SimpleResult>;
  addSilencePattern(
    groupId: string,
    commandId: string,
    level: SilenceLevel,
    pattern: string,
  ): Promise<{ ok: boolean; command: Command | null }>;
  removeSilencePattern(
    groupId: string,
    commandId: string,
    level: SilenceLevel,
    pattern: string,
  ): Promise<{ ok: boolean; command: Command | null }>;
  setCommandSilence(
    groupId: string,
    commandId: string,
    level: SilenceLevel,
    enabled: boolean,
  ): Promise<{ ok: boolean; command: Command | null }>;
  setGroupSilence(
    groupId: string,
    level: SilenceLevel,
    enabled: boolean,
  ): Promise<{ ok: boolean; group: Group | null }>;
  getLogs(processId: string): Promise<LogsSnapshot>;
  getMergedLogs(groupId: string | null): Promise<GroupLogsSnapshot>;
  /** Sources only, to learn about a service that started after the view. */
  getMergedSources(groupId: string | null): Promise<LogSource[]>;
  clearLogs(processId: string): Promise<SimpleResult>;
  listLogs(): Promise<LogListGroup[]>;
  /** Opens the settings window, on `section` when one is given. */
  openConfig(section?: ConfigSection): Promise<SimpleResult>;
  openConfigChangelog(): Promise<SimpleResult>;
  /** Opens the settings window on the report a notice offered. */
  openReport(id: string): Promise<SimpleResult>;
  /** Reports the notices offered, still to send or dismiss; newest first. */
  pendingReports(): Promise<PendingReport[]>;
  onPendingReports(callback: (pending: PendingReport[]) => void): () => void;
  /** The user does not want to report it: it stops being pending. */
  dismissReport(id: string): Promise<SimpleResult>;
  hideTray(): Promise<SimpleResult>;
  onConfigGoto(callback: (target: string) => void): () => void;
  openLogs(
    arg:
      | string
      | {
          processId: string;
          filter?: string;
          detached?: boolean;
          level?: SilenceLevel;
        }
      | { scope: 'all'; level?: SilenceLevel }
      | { scope: 'group'; groupId: string; level?: SilenceLevel },
  ): Promise<SimpleResult>;
  openSilenced(groupId: string, commandId: string): Promise<SimpleResult>;
  getSilencedForCommand(
    groupId: string,
    commandId: string,
  ): Promise<SilencedCommandPayload>;
  setTrayHeight(
    height: number,
  ): Promise<{ ok: boolean; applied?: number | undefined }>;
  /** Whether the user pinned the popover away from the tray icon. */
  getTrayPinned(): Promise<{ pinned: boolean }>;
  /** Forgets the pinned spot and puts the popover back by the tray icon. */
  resetTrayPosition(): Promise<SimpleResult>;
  onTrayPinned(callback: (pinned: boolean) => void): () => void;
  getSettings(): Promise<GlobalSettings>;
  saveSettings(patch: Partial<GlobalSettings>): Promise<GlobalSettings>;
  testNotification(): Promise<SimpleResult>;
  dismissNotification(): Promise<SimpleResult>;
  notificationAction(action: string): Promise<SimpleResult>;
  getIconBattery(): Promise<readonly IconBatteryItem[]>;
  exportConfig(): Promise<ExportResult>;
  importConfig(): Promise<ImportResult>;
  confirmImport(args: {
    preview: ImportPreview;
  }): Promise<{ confirmed: boolean }>;
  applyImportedConfig(args: { token: string }): Promise<ApplyImportResult>;
  pickFolder(defaultPath?: string): Promise<{
    ok: boolean;
    path?: string | undefined;
    error?: string | undefined;
    canceled?: boolean | undefined;
  }>;
  savePreScript(groupId: string, data: unknown): Promise<PreScript | null>;
  deletePreScript(groupId: string, scriptId: string): Promise<SimpleResult>;
  reorderPreScripts(
    groupId: string,
    orderedIds: string[],
  ): Promise<SimpleResult>;
  getPrescriptConfirmContext(
    token: string,
  ): Promise<PrescriptConfirmContext | null>;
  resolvePrescriptConfirm(
    token: string,
    decision: 'confirm' | 'cancel' | 'later',
    /** `at` with `later` (when to install, epoch ms); `resume` with an
     *  update install (bring back what runs). */
    extras?: { at?: number; resume?: boolean },
  ): Promise<SimpleResult>;
  quit(): Promise<SimpleResult>;
  /**
   * The OS this instance is running on (Node's `process.platform`:
   * 'darwin' | 'win32' | 'linux' | …). Static value, not an IPC call —
   * renderers use it to adapt user-facing text to the platform.
   */
  platform: string;
  /** The CPU architecture (Node's `process.arch`: 'arm64' | 'x64' | …). Static
   *  value, shown next to the platform in «Acerca de». */
  arch: string;
  /**
   * Whether this build shipped the dev simulation panel — true for any dev run
   * and for a `DEVBAR_DEV_PANEL=1` package, false for a normal build. Gates
   * loading the panel.
   */
  isDev(): Promise<boolean>;
  /** Dev-only: handlers exist solely while running unpackaged (src/dev). */
  dev: DevSimulationApi;
  getAppVersion(): Promise<string>;
  getChangelog(): Promise<ChangelogPayload>;
  openExternal(url: string): Promise<SimpleResult>;
  /** Copies the bug report to the clipboard and opens GitHub's new-issue
   *  form; bodyIncluded says whether the body rides in the URL or the
   *  user has to paste it. */
  /** With gh, `body` and `title` are what the user reviewed; main redacts
   *  them again and fits them to GitHub's limits before publishing.
   *  `subject` is the id of the report a notice opened. */
  reportIssue(options?: {
    viaGh?: boolean;
    body?: string;
    title?: string;
    subject?: string;
  }): Promise<{
    ok: boolean;
    bodyIncluded?: boolean;
    /** `viaGh` worked: the issue exists (its page may have failed to
     *  open: then `ok` is false and `url` names it). */
    createdWithGh?: boolean;
    url?: string;
    /** `viaGh` failed: the pre-filled form opened instead. */
    ghFailed?: boolean;
    /** gh may have created the issue (it timed out, or gave no URL): the
     *  issue list opened, to check, instead of a second form. */
    ghUncertain?: boolean;
    /** True when the failure happened AFTER the copy: the report is on
     *  the clipboard and manual pasting remains an option. */
    copied?: boolean;
    error?: string;
  }>;
  /** Whether gh is installed and logged in, so `reportIssue` may create
   *  the issue directly with the user's account. */
  reportGhAvailable(): Promise<boolean>;
  /** Same report to the clipboard, but nothing opens: for the user who
   *  prefers pasting it wherever they like. */
  copyReport(subject?: string): Promise<{ ok: boolean; error?: string }>;
  /** The report text as it would be copied, plus how many recent errors
   *  and warnings it lists — for the dialog, before any action. */
  reportPreview(subject?: string): Promise<{
    ok: boolean;
    text?: string;
    errors?: number;
    warnings?: number;
    /** What gh would publish, for the review before it does. */
    ghBody?: string;
    title?: string;
    /** Set when a notice opened it: who detected the problem. */
    origin?: ReportOrigin;
    error?: string;
  }>;
  /**
   * Open the OS notification settings: macOS deep-links to this app's own
   * row, Windows to the notifications page, Linux to the detected desktop's
   * pane (gnome-control-center / kcmshell6). Fails on Linux when no known
   * desktop tool is available so the renderer can show manual hints.
   */
  openNotificationSettings(): Promise<SimpleResult>;
  confirmDirty(
    context: string,
  ): Promise<{ choice: 'cancel' | 'discard' | 'save' }>;
  confirmCloseConfig(): Promise<SimpleResult>;
  onConfigCloseRequested(callback: () => void): () => void;
  buildSilencePattern(line: string | null | undefined): string;
  onUpdate(callback: (payload: GroupState[]) => void): () => void;
  /**
   * Theme pushes, on their own channel. Deriving the theme from the
   * `groups:update` fan-out instead would re-read (and re-validate) the whole
   * config file on every warn/error log line, in every open window.
   */
  onThemeChange(callback: (payload: ThemePreference) => void): () => void;
  /** The global settings, pushed after every save. */
  onSettingsChange(callback: (payload: GlobalSettings) => void): () => void;
  onLog(
    callback: (payload: { id: string; entry: LogEntry }) => void,
  ): () => void;
  onLogsSelect(
    callback: (payload: {
      processId?: string;
      filter?: string;
      scope?: 'all' | 'group';
      groupId?: string | null;
      level?: SilenceLevel | null;
    }) => void,
  ): () => void;
  onBranchesChanged(
    callback: (payload: { repoPath: string }) => void,
  ): () => void;
  onActionDone(
    callback: (payload: { processId: string; code: number | null }) => void,
  ): () => void;
  onToast(
    callback: (payload: { kind: string; message: string }) => void,
  ): () => void;
}

declare global {
  interface Window {
    api: DevBarApi;
  }
}
