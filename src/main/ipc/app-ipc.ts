import type { IpcMainInvokeEvent } from 'electron';
import {
  errorMessage,
  ipcImportPreview,
  ipcRecord,
  ipcString,
  ipcStringField,
  type IpcRegistrar,
} from '../ipc-validators.js';
import type { ImportPayload } from '../../config-io.js';
import type {
  CustomIcon,
  GlobalSettings,
  ReleaseSummary,
} from '../../domain-types.js';
import type {
  ImportPreview,
  ReportOrigin,
  UpdateStatus,
} from '../../ipc-contract.js';
import type { ApplyUpdateResult } from '../assisted-update.js';
import { applyConfigImport } from '../config-import.js';
import { ghBodyError, ghTitleError } from '../../gh-body.js';
import type { ReportSubject } from '../../report-issue.js';
import type { ProblemReports } from '../problem-reports.js';

/**
 * App-level entry points: updates, configuration export/import, the icon
 * battery, the folder picker and the handful of `app:*` calls.
 *
 * The import flow is deliberately two-phase with an opaque token: the renderer
 * gets a PREVIEW of a validated payload, never the payload itself, so it cannot
 * smuggle an unvalidated one back into `config:applyImport`.
 */

type DialogProperty = 'openFile' | 'openDirectory' | 'createDirectory';

export interface AppIpcDeps {
  configStore: {
    exportConfig: () => unknown;
    replaceConfig: (payload: {
      version: number;
      groups: unknown[];
      workflows?: unknown;
      globalSettings: Partial<GlobalSettings>;
      customIcons?: readonly CustomIcon[];
    }) => void;
    writeImportBackup: () => string;
    getGlobalSettings: () => GlobalSettings;
    /** The dev panel's test groups are shown instead of the stored ones. */
    groupsOverlayActive: () => boolean;
  };
  processManager: { stopAll(): Promise<{ ok: boolean; failed: string[] }> };
  configIo: {
    validateImportedConfig: (
      value: unknown,
    ) => { ok: true; payload: ImportPayload } | { ok: false; error: string };
    summarizeImport: (payload: ImportPayload) => ImportPreview;
  };
  files: {
    readText: (filePath: string) => string;
    writeText: (filePath: string, contents: string) => void;
  };
  dialogs: {
    save: (options: {
      title: string;
      defaultPath: string;
      filters: { name: string; extensions: string[] }[];
    }) => Promise<{ canceled: boolean; filePath?: string | undefined }>;
    open: (options: {
      title: string;
      properties: DialogProperty[];
      filters: { name: string; extensions: string[] }[];
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
    folder: (options: {
      title: string;
      properties: DialogProperty[];
      defaultPath?: string;
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
    message: (options: {
      type: 'question' | 'warning';
      buttons: string[];
      defaultId: number;
      cancelId: number;
      message: string;
      detail: string;
    }) => Promise<{ response: number }>;
  };
  updater: {
    status: () => UpdateStatus;
    runUpdateCheck: (options?: { manual?: boolean }) => Promise<unknown>;
    applyUpdate: () => Promise<ApplyUpdateResult>;
    copyInstallCommand: () => Promise<{ ok: boolean; error?: string }>;
    showDownloadedFile: () => { ok: boolean; error?: string };
    canInstallStaged: () => boolean;
    installStagedHeadless: (resume?: boolean) => Promise<ApplyUpdateResult>;
    cancelScheduledInstall: () => void;
  };
  /** stopAll wiped every log buffer, so a stale run id must not linger. */
  /** An import replaces every workflow: no run may outlive its own. */
  workflowRunner: { cancelAll(): void };
  expandTilde: (value: string) => string;
  syncRepoWatchers: () => void;
  applyAutostart: (enabled: boolean) => void;
  broadcast: () => void;
  fetchReleases: (limit: number) => Promise<ReleaseSummary[]>;
  releasesUrl: string;
  iconBattery: unknown;
  devPanelAvailable: boolean;
  appVersion: () => string;
  appQuit: () => void;
  openNotificationSettings: () => Promise<{ ok: boolean; error?: string }>;
  openExternal: (url: string) => void;
  /** Same launch, observable: reportIssue awaits it so a browser that
   *  fails to open surfaces as { ok: false } instead of an unhandled
   *  rejection after a claimed success. */
  openExternalAsync: (url: string) => Promise<unknown>;
  /** Builds the GitHub issue report, copies it to the clipboard and
   *  answers the URL to open (host-provided; see src/report-issue.ts). */
  /** `body` and `about.title`, with gh: what the user reviewed, redacted
   *  again and fitted to GitHub's limits before it is published.
   *  `about.subject`: what a notice offered to report. */
  reportIssue: (
    viaGh: boolean,
    body?: string,
    about?: { title?: string; subject?: ReportSubject | undefined },
  ) => Promise<{
    url: string;
    bodyIncluded: boolean;
    createdWithGh?: boolean;
    ghFailed?: boolean;
    /** gh may have created it: `url` is the issue list to check. */
    ghUncertain?: boolean;
    /** DevBar is quitting: no browser opens. */
    quitting?: boolean;
  }>;
  reportGhAvailable: () => Promise<boolean>;
  /** What the «… ha detectado …» notices offer to report. */
  problemReports: Pick<ProblemReports, 'subject' | 'pending' | 'settle'>;
  /** gh publishes only from the window whose dialog shows the review. */
  isConfigWindowSender: (sender: unknown) => boolean;
  copyReport: (
    subject?: ReportSubject,
  ) => Promise<{ ok: boolean; error?: string }>;
  reportPreview: (subject?: ReportSubject) => {
    text: string;
    errors: number;
    warnings: number;
    /** What gh would publish: the report fitted to GitHub's limit. */
    ghBody: string;
    title: string;
    origin?: ReportOrigin;
  };
  setTimer?: (fn: () => void, ms: number) => unknown;
  newImportToken?: () => string;
}

const IMPORT_TTL_MS = 5 * 60 * 1000;

export function registerAppIpc(ipc: IpcRegistrar, deps: AppIpcDeps): void {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const newToken =
    deps.newImportToken ??
    (() => `imp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
  // Pending import payloads, keyed by opaque token.
  const pendingImports = new Map<string, ImportPayload>();

  // ── Updates ────────────────────────────────────────────────────────────
  ipc.handle('updates:status', () => deps.updater.status());
  ipc.handle('updates:check', () =>
    deps.updater.runUpdateCheck({ manual: true }),
  );
  ipc.handle('updates:apply', () => deps.updater.applyUpdate());
  // «Instalar ahora» on a postponed install: the user picked the moment, so
  // no modal asks again (as from a phone). The updater keeps the schedule's
  // «Volver a iniciar…» choice and forgets the schedule once the swap starts.
  ipc.handle('updates:installNow', () => {
    if (!deps.updater.canInstallStaged())
      return { ok: false, error: 'not_staged' };
    return deps.updater.installStagedHeadless();
  });
  ipc.handle('updates:cancelSchedule', () => {
    deps.updater.cancelScheduledInstall();
    return { ok: true };
  });
  // No arguments on purpose: the command and the file come from main's own
  // update state, never from the renderer.
  ipc.handle('updates:copyCommand', () => deps.updater.copyInstallCommand());
  ipc.handle('updates:showDownload', () => deps.updater.showDownloadedFile());
  // Last 5 releases for the changelog modal, plus the repo's releases page.
  ipc.handle('updates:changelog', async () => ({
    releases: await deps.fetchReleases(5),
    repoUrl: deps.releasesUrl,
  }));

  // ── Config Export / Import ────────────────────────────────────────────
  ipc.handle('config:export', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    let res;
    try {
      res = await deps.dialogs.save({
        title: 'Exportar configuración DevBar',
        defaultPath: `devbar-config-${stamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    try {
      deps.files.writeText(
        res.filePath,
        JSON.stringify(deps.configStore.exportConfig(), null, 2),
      );
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  });

  ipc.handle('config:import', async () => {
    let res;
    try {
      res = await deps.dialogs.open({
        title: 'Importar configuración DevBar',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    const source = res.filePaths && res.filePaths[0];
    if (res.canceled || !source) return { ok: false, canceled: true };
    let raw;
    try {
      raw = deps.files.readText(source);
    } catch (err) {
      return {
        ok: false,
        error: `No se pudo leer el archivo: ${errorMessage(err)}`,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (_err) {
      return { ok: false, error: 'Archivo no es JSON válido' };
    }
    const v = deps.configIo.validateImportedConfig(parsed);
    if (!v.ok) return { ok: false, error: v.error };

    const token = newToken();
    pendingImports.set(token, v.payload);
    setTimer(() => pendingImports.delete(token), IMPORT_TTL_MS);
    return {
      ok: true,
      token,
      preview: deps.configIo.summarizeImport(v.payload),
      path: source,
    };
  });

  ipc.handle(
    'config:confirmImport',
    async (_e: IpcMainInvokeEvent, payload: unknown) => {
      const preview = ipcImportPreview(ipcRecord(payload).preview);
      const detail =
        `Esto sobreescribirá TODA tu configuración actual:\n\n` +
        `· ${preview.groupsCount} grupos\n` +
        `· ${preview.commandsCount} comandos\n` +
        `· ${preview.actionsCount} acciones\n` +
        `· ${preview.workflowsCount} workflows\n` +
        `${preview.hasGlobalSettings ? '· ajustes globales\n' : ''}` +
        `\nSe guardará una copia en pre-import-backup.json antes de aplicar.`;
      let res;
      try {
        res = await deps.dialogs.message({
          type: 'warning',
          buttons: ['Cancelar', 'Importar'],
          defaultId: 0,
          cancelId: 0,
          message: 'Importar configuración',
          detail,
        });
      } catch (err) {
        return { confirmed: false };
      }
      return { confirmed: res.response === 1 };
    },
  );

  ipc.handle(
    'config:applyImport',
    async (_e: IpcMainInvokeEvent, rawPayload: unknown) => {
      const token = ipcStringField(rawPayload, 'token');
      const payload = pendingImports.get(token);
      if (!payload) {
        return {
          ok: false,
          error: 'La importación expiró — vuelve a seleccionar el archivo',
        };
      }
      pendingImports.delete(token);
      return applyConfigImport(deps, payload);
    },
  );

  // ── Icons ────────────────────────────────────────────────────────────
  ipc.handle('icons:get', () => deps.iconBattery);

  // ── Folder picker ─────────────────────────────────────────────────────
  ipc.handle(
    'dialog:pickFolder',
    async (_e: IpcMainInvokeEvent, payload: unknown) => {
      const rawDefaultPath = ipcRecord(payload).defaultPath;
      const defaultPath =
        rawDefaultPath === undefined
          ? undefined
          : ipcString(rawDefaultPath, 'defaultPath');
      const expanded = defaultPath ? deps.expandTilde(defaultPath) : undefined;
      let res;
      try {
        res = await deps.dialogs.folder({
          properties: ['openDirectory', 'createDirectory'],
          title: 'Selecciona una carpeta',
          ...(expanded ? { defaultPath: expanded } : {}),
        });
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
      if (res.canceled || !res.filePaths.length)
        return { ok: false, canceled: true };
      return { ok: true, path: res.filePaths[0] };
    },
  );

  // ── App ───────────────────────────────────────────────────────────────
  // Lets the renderer decide whether to load the dev-only simulation panel.
  ipc.handle('app:isDev', () => deps.devPanelAvailable);
  ipc.handle('app:quit', () => {
    deps.appQuit();
    return { ok: true };
  });
  ipc.handle('app:version', () => deps.appVersion());
  ipc.handle('app:openNotificationSettings', () =>
    deps.openNotificationSettings(),
  );
  // One-click bug report: the host assembles the report (and copies it to
  // the clipboard); here we only route the browser and surface failures.
  // One gh publication at a time: a concurrent request (a second window, a
  // double click) shares the one in flight instead of opening a duplicate.
  let ghReport: Promise<unknown> | null = null;
  ipc.handle('app:reportIssue', (event, options: unknown) => {
    // gh only on an explicit request from the config window, whose dialog
    // shows the text for review first; anything else is the browser flow.
    const viaGh =
      typeof options === 'object' &&
      options !== null &&
      (options as { viaGh?: unknown }).viaGh === true &&
      deps.isConfigWindowSender(event.sender);
    const { subject, title, body } =
      typeof options === 'object' && options !== null
        ? (options as { subject?: unknown; title?: unknown; body?: unknown })
        : {};
    const about = { subject: deps.problemReports.subject(subject) };
    if (!viaGh)
      return sendReport(false, undefined, about).then(settled(subject));
    // gh publishes only the body (and title) the user reviewed in the dialog.
    const invalid =
      (title === undefined ? null : ghTitleError(title)) ?? ghBodyError(body);
    if (invalid !== null) return { ok: false, error: invalid };
    ghReport ??= sendReport(true, String(body), {
      ...(title === undefined ? {} : { title: String(title) }),
      ...about,
    })
      .then(settled(subject))
      .finally(() => {
        ghReport = null;
      });
    return ghReport;
  });
  /** A notice's report that went out (an issue, the form, the clipboard)
   *  is no longer pending; one that failed stays. */
  function settled<
    T extends { ok: boolean; createdWithGh?: boolean; copied?: boolean },
  >(id: unknown): (res: T) => T {
    return (res) => {
      if (res.ok || res.createdWithGh || res.copied)
        deps.problemReports.settle(id);
      return res;
    };
  }
  async function sendReport(
    viaGh: boolean,
    body: string | undefined,
    about: { title?: string; subject?: ReportSubject | undefined },
  ) {
    let report: Awaited<ReturnType<AppIpcDeps['reportIssue']>>;
    try {
      report = await deps.reportIssue(viaGh, body, about);
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    try {
      // Awaited on purpose: the synchronous void-launch could not reject
      // inside a try, so a browser that never opened still answered
      // { ok: true }.
      if (!report.quitting) await deps.openExternalAsync(report.url);
      return {
        ok: true,
        bodyIncluded: report.bodyIncluded,
        ...(report.createdWithGh ? { createdWithGh: true } : {}),
        ...(report.ghFailed ? { ghFailed: true } : {}),
        ...(report.ghUncertain ? { ghUncertain: true } : {}),
      };
    } catch (err) {
      // The report IS on the clipboard already (reportIssue copies before
      // launching): say so, or the renderer would claim total failure and
      // the user would never think of pasting what they have.
      // An issue gh already created stays created: say where it is, so the
      // dialog neither claims a failure nor publishes it again.
      return {
        ok: false,
        copied: true,
        ...(report.createdWithGh
          ? { createdWithGh: true, url: report.url }
          : {}),
        ...(report.ghUncertain ? { ghUncertain: true } : {}),
        error: errorMessage(err),
      };
    }
  }
  // Whether the dialog may offer creating the issue with gh. A probe that
  // throws means no: the browser flow is always there.
  ipc.handle('app:reportGhAvailable', async () => {
    try {
      return await deps.reportGhAvailable();
    } catch {
      return false;
    }
  });
  // Copy-only report: the same clipboard content, nothing opens.
  ipc.handle('app:copyReport', (_event, subject: unknown) =>
    deps
      .copyReport(deps.problemReports.subject(subject))
      .then(settled(subject)),
  );
  // What the report would carry, shown in the dialog before any action.
  ipc.handle('app:reportPreview', (_event, subject: unknown) => {
    try {
      return {
        ok: true,
        ...deps.reportPreview(deps.problemReports.subject(subject)),
      };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  });

  // The reports the notices offered, for the tray; and dismissing one.
  ipc.handle('reports:list', () => deps.problemReports.pending());
  ipc.handle('reports:dismiss', (_event, id: unknown) => {
    deps.problemReports.settle(id);
    return { ok: true };
  });

  // Open an external https URL in the default browser. https-only guard so a
  // renderer bug can't fire arbitrary schemes (file:, javascript:, …).
  ipc.handle('app:openExternal', (_e: IpcMainInvokeEvent, url: unknown) => {
    if (typeof url === 'string' && url.startsWith('https://')) {
      deps.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });
}
