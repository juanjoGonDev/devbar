import path from 'node:path';
import { errorMessage } from './ipc-validators.js';
import { installedBundleIdOf, shouldStageUpdate } from './update-plan.js';
import {
  runAssistedUpdate,
  type ApplyUpdateResult,
  type AssistedUpdateDeps,
} from './assisted-update.js';
import { createLinuxUpdateFlow, type LinuxUpdateDeps } from './linux-update.js';
import { createUpdateStopper } from './update-stopper.js';
import {
  createInstallSchedule,
  type InstallScheduleStore,
} from './install-schedule.js';
import type { ConfirmAnswer } from './confirm-queue.js';
import { pruneStagedVersions } from './update-prune.js';
import { createStagingRetries, downloadVerified } from './update-download.js';
import { installStagedUpdate } from './install-staged-update.js';
import {
  applyAndReport,
  copyPhaseCommand,
  createAvailableNotifier,
  noticeReady,
  showPhaseFile,
} from './update-actions.js';
import {
  createPhaseStore,
  isBusyPhase,
  isFailurePhase,
  isSettledPhase,
  phaseVersion,
} from './update-phase.js';
import type { AvailableUpdate, StagedUpdate } from '../domain-types.js';
import type { UpdatePhase, UpdateStatus } from '../ipc-contract.js';
import { UnsupportedSystemError } from '../self-update-macos.js';
import type { Updater } from './updater-api.js';

/**
 * The update lifecycle around the assisted flow: check GitHub, stage the
 * artifact in the background so applying it later is just a swap-and-relaunch,
 * and install it. Every decision lives in `update-plan.ts`; what is left here
 * is the IO ORDER, which is what makes an update unsafe when it is wrong (an
 * unverified artifact handed to the OS, a prune that deletes the download that
 * just succeeded). Where the flow stands is one explicit state machine
 * (`UpdatePhase`, held by update-phase.ts) that every window renders.
 */

type StagedKind = 'macBundle' | 'appImage' | 'winInstaller' | 'winPortable';

interface UpdaterFs {
  mkdirSync: (dir: string) => void;
  rmSync: (
    target: string,
    options: { recursive?: boolean; force: boolean },
  ) => void;
  readdirSync: (dir: string) => string[];
  isDirectory: (target: string) => boolean;
  /** Text of the installed bundle's Info.plist, or null when unreadable. */
  readInstalledPlist: (bundle: string) => string | null;
}

export interface UpdaterDeps extends AssistedUpdateDeps, LinuxUpdateDeps {
  appVersion: () => string;
  isMac: boolean;
  pid: number;
  /** Null when nothing is newer; REJECTS when the check itself failed. */
  checkForUpdate: (input: {
    owner: string;
    repo: string;
    currentVersion: string;
  }) => Promise<AvailableUpdate | null>;
  stageableAsset: (
    update: AvailableUpdate,
    installed: string | null,
  ) => { url: string; fileName: string; kind: StagedKind } | null;
  stageDownloadedArtifact: (input: {
    filePath: string;
    destDir: string;
    version: string;
    kind: StagedKind;
    digest?: string | undefined;
  }) => Promise<StagedUpdate>;
  extractUpdate: (input: {
    zipPath: string;
    destDir: string;
    version: string;
  }) => Promise<StagedUpdate>;
  canInstallInPlace: (installed: string | null) => installed is string;
  installedAppPath: () => string | null;
  spawnSwap: (input: {
    staged: StagedUpdate;
    target: string;
    scriptDir: string;
    pid: number;
  }) => void;
  updatesDir: () => string;
  updaterFs: UpdaterFs;
  /** Push to every renderer: the full status, or a phase change. */
  send: (
    channel: 'updates:status' | 'updates:phase',
    payload: UpdateStatus | UpdatePhase,
  ) => void;
  refreshTrayIcon: () => void;
  configFocused: () => boolean;
  configOpen: () => boolean;
  /** The «Actualizar automáticamente» switch, read on every automatic check. */
  autoUpdate: () => boolean;
  /** The install modal; «Posponer…» answers `later` with its chosen time. */
  confirmInstall: (version: string) => Promise<ConfirmAnswer>;
  /** Where an install postponed to a time is kept (the config store). */
  installSchedule: InstallScheduleStore;
  copyText: (text: string) => Promise<void>;
  showItemInFolder: (target: string) => void;
}

const BANNER_TITLE = 'DevBar — actualización';
/**
 * Why the dev simulations leave the update alone while the install modal
 * waits: it owns the staged copy, and the release it asks about must stay the
 * one a phone can install too.
 */
const MODAL_OWNS_UPDATE = 'aviso de instalación abierto o descarga en curso';
const OPEN_UPDATES = { cta: { label: 'Ver', action: 'open-about' } };

export function createUpdater(injected: UpdaterDeps): Updater {
  const stopper = createUpdateStopper(injected.downloadFile);
  const deps = {
    ...injected,
    downloadFile: stopper.downloadFile,
    confirmInstall: (version: string) => schedule.confirm(version),
    // An install that starts, by whatever route, is the one a schedule
    // waited for: it must not run (or ask) again after the relaunch.
    markUpdateExit: (resume: boolean) =>
      schedule.forgetOn(injected.markUpdateExit, resume),
  };
  let availableUpdate: AvailableUpdate | null = null;
  let lastUpdateCheckAt: string | null = null; // ISO of the last completed check
  let stagedUpdate: StagedUpdate | null = null; // downloaded, waiting for restart
  let stagingVersion: string | null = null; // download in flight, avoid duplicates
  let asking = false; // the install modal is waiting for an answer
  // A newer release a check found while another downloaded, and whether that
  // check was asked for: it gets the slot when the download ends.
  let pendingStage: { update: AvailableUpdate; manual: boolean } | null = null;
  // The automatic loop must not re-pull ~100 MB every 5 minutes after a
  // failure: a version waits for an explicit retry, or, when it is the one
  // scheduled to install, for a growing wait between tries.
  const failures = createStagingRetries();
  // Versions this Mac cannot launch, with the reason. Unlike a failed
  // download, retrying cannot help, and the assisted .dmg route never runs
  // the check: a retry must answer the reason instead of taking that route.
  const unsupportedVersions = new Map<string, string>();
  let devUpdateSimulated = false;
  const phase = createPhaseStore((next) => deps.send('updates:phase', next));
  const linux = createLinuxUpdateFlow(deps, phase);
  const schedule = createInstallSchedule({
    ...deps, // its store and configOpen
    confirmInstall: injected.confirmInstall,
    stagedVersion: () => stagedUpdate?.version ?? null,
    busy: () => asking || stagingVersion !== null || isBusyPhase(phase.get()),
    installable: () => swappable() !== null,
    install: (resume) => updater.installStagedHeadless(resume),
    ask: () => void applyUpdateAndReport(),
    changed: () => broadcastStatus(),
  });

  const status = (): UpdateStatus => ({
    available: availableUpdate,
    staged: stagedUpdate,
    lastCheckAt: lastUpdateCheckAt,
    currentVersion: deps.appVersion(),
    phase: phase.get(),
    scheduledInstall: schedule.current(),
  });
  const broadcastStatus = (): void => deps.send('updates:status', status());

  /** Non-insistent notice for the manual (assisted) route. */
  const notifyUpdateAvailable = createAvailableNotifier(deps, BANNER_TITLE);

  function announceStaged(staged: StagedUpdate): void {
    // A newer release turned up while this one downloaded: this copy is no
    // longer the update, so it is neither announced nor offered (the newer
    // one waits in `pendingStage` for the slot).
    if (availableUpdate && availableUpdate.version !== staged.version) {
      phase.set({ state: 'available', version: availableUpdate.version });
      broadcastStatus();
      return;
    }
    console.log(`[updates] v${staged.version} descargada, lista para instalar`);
    phase.set({
      state: 'ready-to-install',
      version: staged.version,
      path: staged.appPath,
      install: 'restart',
      command: null,
    });
    broadcastStatus();
    deps.refreshTrayIcon();
    noticeReady(deps.showBannerNotification, BANNER_TITLE, staged.version);
    // Asks with the install modal and waits for the answer: installing
    // restarts DevBar (and the services it runs), so it never happens alone.
    // Only about this copy: a newer release found meanwhile is the next
    // check's to stage and ask about, never an unrequested assisted download.
    // `swappable`: the staged copy is still the release and still fits the
    // install folder; otherwise there is nothing to ask about here.
    // Unless the user already chose a time for it.
    if (swappable() && !schedule.holds(staged.version))
      void applyUpdateAndReport();
  }

  /**
   * Drop the other staged versions, never the one being unpacked now nor the
   * dir the staged copy actually lives in (a sibling of its version dir when
   * Windows held that one open).
   */
  const pruneStagedUpdates = (keep: string): void =>
    pruneStagedVersions(deps.updaterFs, deps.updatesDir(), [
      keep,
      stagingVersion,
      stagedUpdate ? path.basename(path.dirname(stagedUpdate.appPath)) : null,
    ]);

  /**
   * Download the platform's update artifact in the background and stage it
   * next to our config. Resolves the failure reason, or null. A failure stays
   * visible (phase + banner) and can be retried from the Updates pane.
   */
  // Resolves the failure reason, or null.
  async function stageUpdate(update: AvailableUpdate, manual = false) {
    const { version } = update;
    if (stagingVersion !== null && stagingVersion !== version) {
      // One download at a time. A later automatic check for the same release
      // must not undo a manual request for it.
      const asked =
        pendingStage?.update.version === version && pendingStage.manual;
      pendingStage = { update, manual: manual || asked };
      return null;
    }
    // Once a swap is under way, a new staging would prune the copy it uses.
    if (isBusyPhase(phase.get())) return null;
    if (
      !shouldStageUpdate({
        version,
        stagedVersion: stagedUpdate?.version ?? null,
        stagingVersion,
        failedVersions: failures,
      })
    )
      return null;
    // The open install modal is about the staged copy: staging a newer one
    // would prune it from under the answer. The next check stages it.
    const plan = deps.stageableAsset(update, deps.installedAppPath());
    if (asking || !plan) return null;
    stagingVersion = version;
    const updatesDir = deps.updatesDir();
    const filePath = path.join(updatesDir, plan.fileName);
    let failure: string | null = null;
    try {
      deps.updaterFs.mkdirSync(updatesDir);
      const download = await downloadVerified(deps, phase, {
        version,
        url: plan.url,
        dest: filePath,
        fileName: plan.fileName,
      });
      if (download.ok)
        stagedUpdate = await deps.stageDownloadedArtifact({
          filePath,
          destDir: path.join(updatesDir, version),
          version,
          kind: plan.kind,
          digest: download.digest,
        });
      // The quit: no failure, no follow-up staging (`finally` still cleans).
      else if (download.aborted) return null;
      else failure = download.reason;
    } catch (err) {
      failure = `no se pudo preparar: ${errorMessage(err)}`;
      if (err instanceof UnsupportedSystemError)
        unsupportedVersions.set(version, err.message);
      phase.set({ state: 'download-failed', version, reason: failure });
    } finally {
      stagingVersion = null; // first: a failed removal must not keep the slot
      try {
        deps.updaterFs.rmSync(filePath, { force: true });
      } catch (err) {
        console.warn(`[updates] no se pudo borrar: ${errorMessage(err)}`);
      }
      // Housekeeping, deliberately outside the try: a prune that trips over a
      // dangling entry must not mark a perfectly good download as failed and
      // swallow the "restart to install" notice for the rest of the session.
      if (stagedUpdate) pruneStagedUpdates(stagedUpdate.version);
    }
    if (failure === null && stagedUpdate) announceStaged(stagedUpdate);
    if (failure !== null) {
      // Retrying cannot help a copy that failed its check, or a system it
      // does not support; a broken download may well work next time.
      const permanent =
        phase.get().state === 'verify-failed' ||
        unsupportedVersions.has(version);
      const scheduled = schedule.current()?.version === version;
      // A version scheduled to install keeps being staged at each check
      // until it works; a time chosen for one that never can is dropped,
      // and the banner says why.
      const first = failures.failed(version, permanent || !scheduled);
      if (permanent && scheduled) schedule.cancel();
      // Not the once-per-launch notice: a failure is news even after it —
      // its first only: a scheduled version keeps retrying.
      if (first && !deps.configFocused())
        deps.showBannerNotification(
          BANNER_TITLE,
          `No se pudo preparar v${version}: ${failure}`,
          OPEN_UPDATES,
        );
    }
    // Its turn now, success or not, if its check was asked for or automatic
    // updates are still on.
    const next = pendingStage;
    pendingStage = null;
    if (next && (next.manual || deps.autoUpdate()))
      void stageUpdate(next.update, next.manual);
    return failure;
  }

  async function applyUpdate(): Promise<ApplyUpdateResult> {
    if (!availableUpdate) return { ok: false, error: 'no_update' };
    const update = availableUpdate;
    const unsupported = unsupportedVersions.get(update.version);
    if (unsupported) return { ok: false, error: unsupported };
    const current = phase.get();
    // `asking`: the install modal is already up; a second one would queue.
    if (isBusyPhase(current) || stagingVersion !== null || asking)
      return { ok: false, busy: true };
    const staged = stagedUpdate;
    const target = deps.installedAppPath();
    let res: ApplyUpdateResult;
    if (
      staged &&
      staged.version === update.version &&
      deps.canInstallInPlace(target)
    ) {
      asking = true;
      res = await installStagedUpdate(deps, phase, staged, target).finally(
        () => (asking = false),
      );
    } else if (deps.platform === 'linux')
      res = await linux.apply(
        update,
        current,
        deps.stageableAsset(update, target)
          ? () => {
              failures.delete(update.version); // a retry
              return stageUpdate(update);
            }
          : null,
      );
    else res = await runAssistedUpdate(deps, update, phase);
    // Failures that went through the phase store are logged there already.
    if (!res.ok && !res.cancelled && !isFailurePhase(phase.get()))
      console.error(
        `[updates] no se pudo actualizar a v${update.version}: ${res.error ?? 'desconocido'}`,
      );
    return res;
  }

  /**
   * applyUpdate for surfaces that cannot show the result themselves: failures
   * and "your turn" steps become a banner that opens the Updates pane.
   */
  const applyUpdateAndReport = (): Promise<void> =>
    applyAndReport(applyUpdate, phase.get, (report) =>
      deps.showBannerNotification(BANNER_TITLE, report, OPEN_UPDATES),
    );

  /** The staged update and where it goes, when a swap could start now. */
  const swappable = (): { staged: StagedUpdate; target: string } | null => {
    const staged = stagedUpdate;
    const target = deps.installedAppPath();
    if (
      !staged ||
      staged.version !== availableUpdate?.version ||
      isBusyPhase(phase.get()) ||
      stagingVersion !== null ||
      !deps.canInstallInPlace(target)
    )
      return null;
    return { staged, target };
  };

  const updater: Updater = {
    status,
    broadcastStatus,
    pruneStagedUpdates,
    applyUpdate,
    canInstallStaged: () => swappable() !== null,
    // Headless (a phone, «Instalar ahora»): a postponed install's own
    // «Volver a iniciar…» choice still stands.
    installStagedHeadless: async (resume?: boolean) => {
      // A swap already under way (a double click): never a second one.
      if (isBusyPhase(phase.get())) return { ok: false, busy: true };
      const ready = swappable();
      if (!ready) return { ok: false, error: 'not_staged' };
      return installStagedUpdate(deps, phase, ready.staged, ready.target, {
        ask: false,
        resume: resume ?? schedule.current()?.resume ?? true,
      });
    },
    available: () => availableUpdate,
    staged: () => stagedUpdate,
    applyUpdateAndReport,
    copyInstallCommand: () => copyPhaseCommand(phase.get(), deps.copyText),
    showDownloadedFile: () => showPhaseFile(phase.get(), deps.showItemInFolder),

    /**
     * Check GitHub for a newer release. Kept NON-insistent: at most one notice
     * per launch from the automatic loop, or on a manual check. A failed check
     * is reported as such — never as "up to date".
     */
    async runUpdateCheck({ manual = false } = {}) {
      // With automatic updates off, an install the user scheduled is still
      // theirs: the check runs only to stage that version again (a restart
      // forgot the staged copy), never to discover another one.
      const automatic = manual || deps.autoUpdate();
      const scheduled = schedule.current()?.version ?? null;
      if (!automatic && scheduled === null) return status();
      if (manual && isSettledPhase(phase.get()))
        phase.set({ state: 'checking' });
      let found: AvailableUpdate | null;
      try {
        found = await deps.checkForUpdate({
          ...deps.repo,
          currentVersion: deps.appVersion(),
        });
      } catch (err) {
        const reason = errorMessage(err);
        if (isSettledPhase(phase.get()))
          phase.set({ state: 'check-failed', reason });
        else console.error(`[updates] check-failed: ${reason}`);
        broadcastStatus();
        return status();
      }
      lastUpdateCheckAt = new Date().toISOString();
      if (!automatic && found?.version !== scheduled) {
        schedule.cancel(); // that release is no longer the one on offer
        return status();
      }
      // A simulated update owns the slot until the dev panel releases it, and
      // the install modal owns it while it waits (a phone installs that one);
      // a newer release is picked up by the next check.
      if (!devUpdateSimulated && !asking) availableUpdate = found || null;
      const current = phase.get();
      const known = phaseVersion(current);
      // A newer release than the one a failure is about replaces that failure.
      if (
        isSettledPhase(current) ||
        (!isBusyPhase(current) &&
          known !== null &&
          known !== availableUpdate?.version)
      )
        phase.set(
          availableUpdate
            ? { state: 'available', version: availableUpdate.version }
            : { state: 'idle' },
        );
      deps.refreshTrayIcon();
      if (found && !devUpdateSimulated) {
        // When this install shape supports an in-place update, stay quiet until
        // the download is on disk — one notice ("reinicia") beats two.
        if (deps.stageableAsset(found, deps.installedAppPath())) {
          // The switch may have gone off while the check was in flight.
          if (manual || deps.autoUpdate() || found.version === scheduled)
            void stageUpdate(found, manual);
        } else notifyUpdateAvailable(found.version, manual);
      }
      broadcastStatus();
      return status();
    },

    /**
     * Everything staging does once the bytes are on disk, kept apart from the
     * download so the dev simulation can exercise this half for real with a
     * locally built zip — the half where a bad bundle would actually bite.
     */
    async stageFromZip(zipPath, update): Promise<void> {
      // A real download finishing later would prune what this stages, even
      // with its modal open (the real paths never open one mid-download).
      if (asking || stagingVersion !== null) throw new Error(MODAL_OWNS_UPDATE);
      // Unpacking over the staged copy would wipe it before knowing it works.
      if (stagedUpdate?.version === update.version)
        throw new Error(`v${update.version} ya está preparada`);
      stagingVersion = update.version; // and no real download starts meanwhile
      const unpacking = deps.extractUpdate({
        zipPath,
        destDir: path.join(deps.updatesDir(), update.version),
        version: update.version,
      });
      const staged = await unpacking.finally(() => (stagingVersion = null));
      // Published only with its copy on disk: a failure leaves it as it was.
      unsupportedVersions.delete(update.version);
      devUpdateSimulated = true;
      availableUpdate = update;
      stagedUpdate = staged;
      announceStaged(staged);
    },

    installedBundleId: () => installedBundleIdOf(deps),

    startCheckLoop: (power) => {
      stopper.startLoop(() => void updater.runUpdateCheck());
      schedule.follow(power); // a timer sleeps with the machine
    },
    cancelScheduledInstall: () => schedule.cancel(),
    stop: () => {
      stopper.stop();
      schedule.stop(); // its record stays for the next launch
    },

    setSimulatedUpdate(update): void {
      if (asking || stagingVersion !== null) throw new Error(MODAL_OWNS_UPDATE);
      devUpdateSimulated = update !== null;
      availableUpdate = update;
    },
  };
  return updater;
}
