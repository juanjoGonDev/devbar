import os from 'node:os';
import path from 'node:path';
import type { DevHooks } from '../dev/dev-ipc.js';
import type { FixtureEnvironment } from '../dev/fixture-groups.js';
import type { AvailableUpdate } from '../domain-types.js';
import type { ConfirmQueue } from './confirm-queue.js';
import type { TrayColor } from '../ipc-contract.js';
import type { TemporaryMark } from '../ipc-contract/mcp-api.js';
import type { Group, Workflow } from '../domain-types.js';
import { sendToRenderers, type WindowRegistry } from './renderer-bus.js';

/**
 * The bridge the development-only simulation panel reaches the running app
 * through. Presence of `src/dev` IS the switch: a normal build strips it, and
 * a build made with DEVBAR_DEV_PANEL=1 keeps it — which is how the panel can be
 * exercised inside a REAL installed bundle, the only place notifications and
 * the updater behave for real.
 */

export interface DevPanelDeps {
  currentVersion: () => string;
  setSimulatedUpdate: (update: AvailableUpdate | null) => void;
  setSimulatedTrayColor: (color: TrayColor | null) => void;
  setSimulatedTrayCount: (count: number | null) => void;
  /** macOS renders the count as title text; applied before the next tick. */
  applyTrayTitleCount: (count: number | null) => void;
  refreshTrayIcon: () => void;
  broadcastUpdateStatus: () => void;
  showBanner: (
    title: string,
    body: string,
    options?: { cta?: { label: string; action: string } },
  ) => void;
  showFallbackBanner: (
    title: string,
    body: string,
    options?: { cta?: { label: string; action: string } },
  ) => void;
  showCompletionNotification: (title: string, body: string) => void;
  /** The script confirmation and the install modal, as the app shows them. */
  confirms: Pick<ConfirmQueue, 'confirmInteractive' | 'previewInstall'>;
  toast: (kind: string, message: string) => void;
  installedBundle: () => string | null;
  updatesDir: () => string;
  /** Stages the zip and, only once it is unpacked, publishes `update`. */
  stageFromZip: (zipPath: string, update: AvailableUpdate) => Promise<void>;
  removeFile: (target: string) => void;
  stagedVersion: () => string | null;
  pruneStagedUpdates: (keep: string) => void;
  fixtures: DevHooks['fixtures'];
  problemReports: DevHooks['problemReports'];
  /** Where the sample temporary marks come from, and go to. */
  configStore: { listGroups(): Group[]; listWorkflows(): Workflow[] };
  registry: WindowRegistry;
  /** The real temporary marks, shown again after the sample. */
  temporaryMarks: () => TemporaryMark[];
}

const SAMPLE_CLIENT = 'Claude Code (simulado)';
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

/** The first group as a whole, the second group's first command, action
 *  and pre-script, and the first workflow: one mark of each kind, each
 *  going at another moment so every tooltip wording shows (the pre-script
 *  waiting for a temporary workflow that runs it). */
function sampleMarks(deps: DevPanelDeps): TemporaryMark[] {
  const [first, second] = deps.configStore.listGroups();
  const marks: TemporaryMark[] = [];
  const client = SAMPLE_CLIENT;
  if (first)
    marks.push({
      kind: 'group',
      groupId: first.id,
      id: first.id,
      client,
      until: 'devbar_closes',
    });
  for (const [kind, item, lifetime] of [
    ['command', second?.commands?.[0], { until: 'after_run', seconds: 600 }],
    ['action', second?.actions?.[0], { until: 'session_ends' }],
    [
      'prescript',
      second?.preScripts?.[0],
      { until: 'session_ends', deferred: true },
    ],
  ] as const)
    if (second && item)
      marks.push({
        kind,
        groupId: second.id,
        id: item.id,
        client,
        ...lifetime,
      });
  const workflow = deps.configStore.listWorkflows()[0];
  if (workflow)
    marks.push({
      kind: 'workflow',
      groupId: null,
      id: workflow.id,
      client,
      until: 'after_time',
      dueAt: Date.now() + TWO_DAYS_MS,
    });
  return marks;
}

/**
 * Where the dev panel's test groups run. In a dev run the app path is the
 * checkout itself, which gives one fixture a real branch selector; an
 * installed app has no repository to offer, so everything uses the temp dir.
 */
export function fixtureEnvironment(input: {
  platform: NodeJS.Platform;
  execPath: string;
  tmpDir: string;
  appPath: string;
  isPackaged: boolean;
  exists: (target: string) => boolean;
}): FixtureEnvironment {
  const isCheckout =
    !input.isPackaged && input.exists(path.join(input.appPath, '.git'));
  return {
    platform: input.platform,
    execPath: input.execPath,
    tmpDir: input.tmpDir,
    repoPath: isCheckout ? input.appPath : null,
  };
}

/**
 * The running app's side of the "Grupos y workflows de prueba" overlay: the
 * overlay in the store, the workflow runner and process manager the fixture
 * runs and processes live in, and the repaint that shows the swap in every
 * window.
 */
export function createFixtureHost(deps: {
  app: { isPackaged: boolean; getAppPath: () => string };
  pathExists: (target: string) => boolean;
  setOverlay: DevHooks['fixtures']['setOverlay'];
  /** What the app lists now: the overlay's workflows while it is on. */
  listWorkflows: () => readonly { id: string }[];
  workflowRunner: {
    isRunning: (id: string) => boolean;
    stop: (id: string) => { ok: boolean };
    current: (id: string) => Promise<unknown> | null;
  };
  processManager: {
    allStates: () => readonly { id: string }[];
    stop: DevHooks['fixtures']['stop'];
    removeState: (id: string) => void;
  };
  refresh: () => void;
}): DevHooks['fixtures'] {
  return {
    environment: () =>
      fixtureEnvironment({
        platform: process.platform,
        execPath: process.execPath,
        tmpDir: os.tmpdir(),
        appPath: deps.app.getAppPath(),
        isPackaged: deps.app.isPackaged,
        exists: deps.pathExists,
      }),
    setOverlay: deps.setOverlay,
    runningWorkflowIds: () =>
      deps
        .listWorkflows()
        .map((workflow) => workflow.id)
        .filter((id) => deps.workflowRunner.isRunning(id)),
    stopWorkflow: async (id) => {
      if (!deps.workflowRunner.isRunning(id)) return;
      const inFlight = deps.workflowRunner.current(id);
      deps.workflowRunner.stop(id);
      // Settled either way: what matters is that its last run is recorded
      // while the overlay is still up.
      await inFlight?.then(
        () => undefined,
        () => undefined,
      );
    },
    processIds: () => deps.processManager.allStates().map((entry) => entry.id),
    stop: (id) => deps.processManager.stop(id),
    removeState: (id) => deps.processManager.removeState(id),
    refresh: deps.refresh,
  };
}

export function createDevHooks(deps: DevPanelDeps): DevHooks {
  const setSimulatedUpdate = (update: AvailableUpdate | null): void => {
    deps.setSimulatedUpdate(update);
    deps.refreshTrayIcon();
    deps.broadcastUpdateStatus();
  };
  return {
    currentVersion: () => deps.currentVersion(),
    setSimulatedUpdate,
    setSimulatedTrayColor: (color) => deps.setSimulatedTrayColor(color),
    setSimulatedTrayCount: (count) => {
      deps.setSimulatedTrayCount(count);
      deps.applyTrayTitleCount(count);
      deps.refreshTrayIcon();
    },
    showBanner: (title, body, options) => deps.showBanner(title, body, options),
    showFallbackBanner: (title, body, options) =>
      deps.showFallbackBanner(title, body, options),
    showCompletionNotification: (title, body) =>
      deps.showCompletionNotification(title, body),
    // A preview: anything real (an install, a script) pushes it aside.
    askToInstall: (version) => deps.confirms.previewInstall(version),
    // Dev-only manual trigger, unrelated to the real pipeline: a pipeline
    // cancel must never close this simulated dialog, and no real group backs
    // it.
    openPrescriptConfirm: (name, command) =>
      void deps.confirms.confirmInteractive(
        {
          name,
          command,
          args: [],
          confirmSecs: null,
          confirmOnTimeout: 'cancel',
        },
        null,
      ),
    toast: (kind, message) => deps.toast(kind, message),
    logError: (message) => console.error(message),
    previewTemporary: (on) =>
      sendToRenderers(
        deps.registry,
        'mcp:temporary',
        on ? sampleMarks(deps) : deps.temporaryMarks(),
      ),
    problemReports: deps.problemReports,
    fixtures: deps.fixtures,
    // Not process.execPath: unpackaged that resolves to Electron's own bundle,
    // which passes the guard and then fails deep inside the copy.
    installedBundle: () => deps.installedBundle(),
    updatesDir: () => deps.updatesDir(),
    stageLocalUpdate: async (zipPath, update) => {
      try {
        // The updater publishes `update` only with its copy unpacked, so a
        // refusal or a failure leaves the release as it was.
        await deps.stageFromZip(zipPath, update);
      } finally {
        // Cleanup only: a zip left behind must not turn a staging that worked
        // into a failure, nor skip the prune below.
        try {
          deps.removeFile(zipPath);
        } catch (err) {
          console.warn(
            `[dev] no se pudo borrar ${zipPath}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        // Prune by what IS staged, not by what we wanted to stage: on a failure
        // the latter deletes the update already waiting, and the staged pointer
        // would still point into that directory.
        const staged = deps.stagedVersion();
        if (staged !== null) deps.pruneStagedUpdates(staged);
      }
    },
  };
}

/**
 * Load the panel's IPC surface, if this build carries it. The dynamic import
 * is what lets a packaged build drop `src/dev` entirely: the module simply is
 * not there, and the rejection is the expected outcome rather than an error.
 */
export function registerDevPanel(
  available: boolean,
  deps: DevPanelDeps,
  load: () => Promise<{ registerDevIpc: (hooks: DevHooks) => void }>,
): void {
  if (!available) return;
  void load()
    .then(({ registerDevIpc }) => registerDevIpc(createDevHooks(deps)))
    .catch(() => {
      /* dev panel absent (packaged build) — nothing to register */
    });
}
