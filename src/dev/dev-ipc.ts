import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { buildSimulatedUpdate } from './simulate-update.js';
import type { AvailableUpdate } from '../domain-types.js';
import type { PendingReport, TrayColor } from '../ipc-contract.js';
import { parseTrayCount } from '../tray-icon.js';
import { createFixtureMode, type FixtureHost } from './fixture-mode.js';

/**
 * Everything the simulation panel needs to reach back into the running app.
 * Injected by main so this module never imports main's mutable state — which
 * is also what lets the whole file be dropped from the packaged build.
 */
export interface DevHooks {
  /** null clears the simulation and hands control back to the real check. */
  setSimulatedUpdate(update: AvailableUpdate | null): void;
  /** null releases the override and repaints from the real aggregated state. */
  setSimulatedTrayColor(color: TrayColor | null): void;
  /**
   * Forces the tray error/warning count (badge on win/linux, title on
   * macOS) without real errors. null releases the override.
   */
  setSimulatedTrayCount(count: number | null): void;
  /** The real path: native when macOS accepts it, in-app banner otherwise. */
  showBanner(
    title: string,
    body: string,
    options?: { cta?: { label: string; action: string } },
  ): void;
  /** Straight to the in-app banner, bypassing the native attempt. */
  showFallbackBanner(
    title: string,
    body: string,
    options?: { cta?: { label: string; action: string } },
  ): void;
  showCompletionNotification(title: string, body: string): void;
  /** The updater's own «Reiniciar e instalar» prompt, nothing staged. */
  askToInstall(version: string): Promise<boolean>;
  openPrescriptConfirm(name: string, command: string): void;
  /** The .app we are running from, or null when it is not an installed bundle. */
  installedBundle(): string | null;
  /** Where staged updates live, so the simulated one is cleaned up with them. */
  updatesDir(): string;
  /** The production staging path, minus the download it no longer needs. */
  /** Stages the zip; `update` becomes the simulated release only once its
   *  copy is unpacked, so a refused or failed staging leaves it as it was. */
  stageLocalUpdate(zipPath: string, update: AvailableUpdate): Promise<void>;
  toast(kind: string, message: string): void;
  /** An error through the real logger, as one of DevBar's own would be. */
  logError(message: string): void;
  /** Marks sample items as temporary in every window; false shows the real
   *  ones again. Nothing is created nor removed. */
  previewTemporary(on: boolean): void;
  /** The report notices (src/main/problem-reports.ts). */
  problemReports: {
    assistantProposed(draft: {
      client: string;
      title: string;
      description: string;
      steps?: string;
    }): boolean;
    pending(): Pick<PendingReport, 'id'>[];
    settle(id: string): void;
    resetLimits(): void;
  };
  currentVersion(): string;
  /** What the "Grupos de prueba" overlay needs from the running app. */
  fixtures: FixtureHost;
}

const TRAY_COLORS: readonly TrayColor[] = [
  'stopped',
  'running',
  'warn',
  'error',
];

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback;
}

/** Bump the minor of a semver string; used for the default fake version. */
export function nextMinor(version: string): string {
  const parts = version.split('.').map((n) => Number.parseInt(n, 10));
  const [major, minor] = parts;
  if (
    parts.length !== 3 ||
    major === undefined ||
    minor === undefined ||
    Number.isNaN(major) ||
    Number.isNaN(minor)
  ) {
    return '99.0.0';
  }
  return `${major}.${minor + 1}.0`;
}

/** What a connected assistant would propose: a mention and a link included,
 *  to check that the review and the issue show them only as code. */
const SAMPLE_DRAFT = {
  client: 'Claude Code (simulado)',
  title: 'start no arranca un grupo sin comandos',
  description:
    'Al llamar a start sobre un grupo sin comandos, DevBar responde «Internal error» en vez de decir que no hay nada que arrancar. Lleva una mención (@alguien) y un enlace ([aquí](https://example.com)) para comprobar que en el reporte salen como código.',
  steps:
    '1. Crea un grupo sin comandos.\n2. Pide a la IA que lo arranque con la herramienta start.',
};

/** A simulated update with no downloadable artifact (banner/chip testing). */
function simulatedUpdate(version: string): AvailableUpdate {
  return {
    version,
    url: `https://github.com/juanjoGonDev/devbar/releases/tag/v${version}`,
    dmgUrl: null,
    zipUrl: null,
    setupUrl: null,
    appImageUrl: null,
    debUrl: null,
  };
}

export function registerDevIpc(hooks: DevHooks): void {
  const fixtureMode = createFixtureMode(hooks.fixtures);
  // The panel shows no result of its own: a refusal (the install modal is
  // waiting) or a failure reaches the developer as a toast.
  const refuse = (error: unknown): { ok: false; error: string } => {
    const message = messageOf(error);
    hooks.toast('error', message);
    return { ok: false, error: message };
  };

  // "Grupos de prueba": the app shows only the fixture set while it is on,
  // with the user's own groups hidden but untouched (see fixture-mode.ts).
  ipcMain.handle('dev:fixtureGroupsStatus', () => fixtureMode.status());
  ipcMain.handle(
    'dev:setFixtureGroups',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = asRecord(payload);
      return raw.on === true
        ? fixtureMode.enable(raw.repeat)
        : fixtureMode.disable();
    },
  );

  ipcMain.handle(
    'dev:simulateUpdate',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = asRecord(payload);
      const version = asString(raw.version, nextMinor(hooks.currentVersion()));
      try {
        hooks.setSimulatedUpdate(simulatedUpdate(version));
      } catch (error: unknown) {
        return refuse(error);
      }
      return { ok: true, version };
    },
  );

  /**
   * The whole update, for real: build a copy of this bundle one minor up, then
   * hand it to the same staging code a release goes through. What it proves is
   * what a fake `availableUpdate` cannot — that the seal verifies, the swap
   * script survives our own exit, and the app comes back on the new version.
   */
  ipcMain.handle('dev:simulateRealUpdate', async () => {
    const bundlePath = hooks.installedBundle();
    if (!bundlePath)
      return {
        ok: false,
        error:
          'Solo desde una app instalada: `pnpm install-local:dev` y ábrela desde /Applications.',
      };
    const version = nextMinor(hooks.currentVersion());
    try {
      const zipPath = await buildSimulatedUpdate({
        bundlePath,
        workDir: hooks.updatesDir(),
        version,
      });
      await hooks.stageLocalUpdate(zipPath, simulatedUpdate(version));
      return { ok: true, version };
    } catch (error: unknown) {
      return refuse(error);
    }
  });

  ipcMain.handle('dev:clearUpdate', () => {
    try {
      hooks.setSimulatedUpdate(null);
    } catch (error: unknown) {
      return refuse(error);
    }
    return { ok: true };
  });

  ipcMain.handle(
    'dev:simulateTrayColor',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = asRecord(payload);
      const value = raw.color;
      const color = TRAY_COLORS.find((candidate) => candidate === value);
      hooks.setSimulatedTrayColor(color ?? null);
      return { ok: true, color: color ?? null };
    },
  );

  ipcMain.handle(
    'dev:simulateTrayCount',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const count = parseTrayCount(asRecord(payload).count);
      hooks.setSimulatedTrayCount(count);
      return { ok: true, count };
    },
  );

  ipcMain.handle(
    'dev:simulateBanner',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = asRecord(payload);
      const withCta = raw.cta === true;
      hooks.showBanner(
        'DevBar — prueba',
        withCta ? 'Aviso de prueba con acción.' : 'Aviso de prueba sin acción.',
        withCta ? { cta: { label: 'Ver', action: 'open-about' } } : undefined,
      );
      return { ok: true };
    },
  );

  // The fallback on its own. Worth simulating separately: in a signed bundle
  // the normal path takes the native route, so the in-app banner would never
  // be exercised otherwise — and it is still what dev runs and rejected
  // notifications land on.
  ipcMain.handle(
    'dev:simulateFallbackBanner',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = asRecord(payload);
      const withCta = raw.cta === true;
      hooks.showFallbackBanner(
        'DevBar — reserva',
        withCta ? 'Banner propio con acción.' : 'Banner propio sin acción.',
        withCta ? { cta: { label: 'Ver', action: 'open-about' } } : undefined,
      );
      return { ok: true };
    },
  );

  // Only to SEE the prompt: nothing is staged, so its button installs nothing.
  ipcMain.handle('dev:simulateInstallPrompt', () => {
    const version = nextMinor(hooks.currentVersion());
    hooks
      .askToInstall(version)
      .catch((error: unknown) =>
        hooks.toast('error', `No se pudo abrir el aviso: ${messageOf(error)}`),
      );
    return { ok: true, version };
  });

  // Goes through the same gate as a real success notification, so this also
  // tells you whether "avisar de acciones completadas" is switched on.
  ipcMain.handle('dev:simulateSuccess', () => {
    hooks.showCompletionNotification(
      'DevBar — prueba',
      'Notificación de éxito simulada.',
    );
    return { ok: true };
  });

  // «… ha detectado …»: the limits are reset so the notice shows now, and
  // the error goes through the real logger, so the notice, the tray strip
  // and the report are exactly what a user would get.
  ipcMain.handle('dev:errorReport', () => {
    hooks.problemReports.resetLimits();
    hooks.logError(
      '[dev] Error simulado: así se ve «DevBar ha detectado un error»',
    );
    return { ok: true };
  });
  ipcMain.handle('dev:aiReport', () => {
    hooks.problemReports.resetLimits();
    return hooks.problemReports.assistantProposed(SAMPLE_DRAFT)
      ? { ok: true }
      : refuse(new Error('DevBar no puede mostrar avisos ahora'));
  });
  ipcMain.handle(
    'dev:temporaryPreview',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      hooks.previewTemporary(asRecord(payload).on === true);
      return { ok: true };
    },
  );
  ipcMain.handle('dev:clearReports', () => {
    for (const { id } of hooks.problemReports.pending())
      hooks.problemReports.settle(id);
    return { ok: true };
  });

  ipcMain.handle('dev:simulatePrescriptConfirm', () => {
    hooks.openPrescriptConfirm('Script de prueba', 'echo "hola desde dev"');
    return { ok: true };
  });

  ipcMain.handle('dev:simulateToast', (_e: IpcMainInvokeEvent, payload) => {
    const raw = asRecord(payload);
    const kind = asString(raw.kind, 'ok');
    hooks.toast(
      kind,
      kind === 'error' ? 'Toast de error simulado.' : 'Toast simulado.',
    );
    return { ok: true };
  });
}
