// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openConfigWindow, updateStatus } from './helpers/config-window.js';
import type { RendererWindow } from './helpers/renderer-dom.js';
import type { UpdatePhase, UpdateStatus } from '../src/ipc-contract.js';
import { tipOf } from './helpers/tip.js';

function button(id: string): HTMLButtonElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLButtonElement)) throw new Error(`no #${id}`);
  return el;
}

function checkLabel(): string {
  return document.querySelector('#check-updates .btn-label')?.textContent ?? '';
}

function statusText(): string {
  return document.getElementById('update-status')?.textContent ?? '';
}

function versionChip(): HTMLElement {
  const el = document.getElementById('app-version');
  if (!el) throw new Error('no #app-version');
  return el;
}

function toastText(): string {
  return document.getElementById('toast')?.textContent ?? '';
}

function el(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no #${id}`);
  return found;
}

/** The badge state of the update card, which picks its colour and glyph. */
function cardState(): string | undefined {
  return el('update-card').dataset.state;
}

function cardTitle(): string {
  return el('update-title').textContent ?? '';
}

function progressBar(): HTMLProgressElement {
  const found = document.getElementById('update-progress');
  if (!(found instanceof HTMLProgressElement))
    throw new Error('no #update-progress');
  return found;
}

const MB = 1024 * 1024;
const DEB = '/home/pi/Downloads/DevBar-9.9.9-linux-arm64.deb';

/** Boots the pane with release 9.9.9 known, then pushes `phase`. */
async function withPhase(
  win: RendererWindow,
  phase: UpdatePhase,
): Promise<void> {
  await win.settle('getUpdateStatus', updateStatus('9.9.9'));
  await win.push('onUpdatePhase', phase);
}

function staged(version: string): UpdateStatus {
  return {
    ...updateStatus(version),
    staged: { version, appPath: `/tmp/${version}/DevBar.app` },
  };
}

describe('renderer/config/updates-pane.ts', () => {
  let win: RendererWindow | null = null;

  afterEach(() => {
    win?.close();
    win = null;
  });

  describe('status line', () => {
    it('says "al día" and hides the install button with no release', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus(null));
      expect(statusText()).toBe('Aún no se ha buscado ninguna actualización');
      expect(button('apply-update').style.display).toBe('none');
      expect(versionChip().classList.contains('has-update')).toBe(false);
      expect(tipOf(versionChip())).toBe('Ver changelog');
    });

    it('dates the last check without repeating the headline', async () => {
      win = await openConfigWindow();
      const at = new Date();
      at.setHours(14, 41, 0, 0);
      await win.settle('getUpdateStatus', {
        ...updateStatus(null),
        lastCheckAt: at.getTime(),
      });
      expect(cardTitle()).toBe('Estás al día');
      expect(statusText()).toBe('Última búsqueda hoy a las 14:41');
    });

    it('offers the download when a release is available', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', {
        ...updateStatus('9.9.9'),
        lastCheckAt: Date.parse('2026-01-02T10:30:00Z'),
      });
      expect(statusText()).toContain('Actualización v9.9.9 disponible');
      expect(statusText()).not.toContain('nunca');
      expect(button('apply-update').textContent).toBe('Actualizar a v9.9.9');
      expect(versionChip().classList.contains('has-update')).toBe(true);
      expect(tipOf(versionChip())).toContain('v9.9.9 disponible');
    });

    it('offers the restart once the release is staged', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', staged('9.9.9'));
      expect(statusText()).toContain('descargada, lista para instalar');
      expect(button('apply-update').textContent).toBe(
        'Reiniciar e instalar v9.9.9',
      );
    });

    it('says when a postponed install runs, offering it now or not at all', async () => {
      win = await openConfigWindow();
      const today = new Date();
      const at = new Date(
        today.getFullYear(),
        today.getMonth(),
        // Tomorrow: today's 22:00 is already past late in the evening.
        today.getDate() + 1,
        22,
        0,
      ).toISOString();
      await win.settle('getUpdateStatus', {
        ...staged('9.9.9'),
        scheduledInstall: { version: '9.9.9', at, resume: true },
      });
      expect(statusText()).toContain('Se instalará mañana a las 22:00');
      expect(button('apply-update').textContent).toBe('Instalar ahora');
      const cancel = button('cancel-scheduled-install');
      expect(cancel.hidden).toBe(false);
      button('apply-update').click();
      expect(win.callCount('installUpdateNow')).toBe(1);
      expect(win.callCount('applyUpdate')).toBe(0);
      cancel.click();
      expect(win.callCount('cancelScheduledInstall')).toBe(1);
    });

    it('keeps a schedule’s time current: pending once it has passed', async () => {
      win = await openConfigWindow();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      try {
        const soon = new Date(Date.now() + 90_000).toISOString();
        await win.settle('getUpdateStatus', {
          ...staged('9.9.9'),
          scheduledInstall: { version: '9.9.9', at: soon, resume: true },
        });
        expect(statusText()).toContain('Se instalará');
        vi.setSystemTime(Date.now() + 120_000);
        vi.advanceTimersByTime(60_000);
        expect(statusText()).toContain('Instalación pendiente');
      } finally {
        vi.useRealTimers();
      }
    });

    it('installs once however often «Instalar ahora» is clicked meanwhile', async () => {
      win = await openConfigWindow();
      const today = new Date();
      const at = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
        23,
        0,
      ).toISOString();
      await win.settle('getUpdateStatus', {
        ...staged('9.9.9'),
        scheduledInstall: { version: '9.9.9', at, resume: true },
      });
      button('apply-update').click();
      expect(button('apply-update').disabled).toBe(true);
      button('apply-update').click();
      expect(win.callCount('installUpdateNow')).toBe(1);
    });

    it('names what its cancel button cancels', async () => {
      win = await openConfigWindow();
      const cancel = button('cancel-scheduled-install');
      expect(cancel.getAttribute('aria-label')).toBe(
        'Cancelar la instalación programada',
      );
      expect(tipOf(cancel)).toBe('Cancelar la instalación programada');
    });

    it('hides the cancel button with nothing scheduled', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', staged('9.9.9'));
      expect(button('cancel-scheduled-install').hidden).toBe(true);
    });

    it('ignores an empty status', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', null);
      expect(statusText()).toBe('');
    });

    it('survives a rejected initial read', async () => {
      win = await openConfigWindow();
      await win.fail('getUpdateStatus', new Error('offline'));
      expect(statusText()).toBe('');
    });
  });

  describe('status badge', () => {
    it('shows a check when there is nothing to install', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus(null));
      expect(cardState()).toBe('ok');
      expect(cardTitle()).toBe('Estás al día');
    });

    it('stands out when a release is waiting', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      expect(cardState()).toBe('available');
      expect(cardTitle()).toBe('Actualización disponible');
    });

    it('spins while a download runs', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'downloading',
        version: '9.9.9',
        received: 1,
        total: 2,
      });
      expect(cardState()).toBe('busy');
      expect(cardTitle()).toBe('Actualizando DevBar');
    });

    it('spins while a check runs', async () => {
      win = await openConfigWindow();
      await withPhase(win, { state: 'checking' });
      expect(cardState()).toBe('busy');
      expect(cardTitle()).toBe('Buscando actualizaciones');
    });

    it('turns red when a step failed', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'download-failed',
        version: '9.9.9',
        reason: 'ECONNRESET',
      });
      expect(cardState()).toBe('error');
      expect(cardTitle()).toBe('No se pudo actualizar');
    });

    it('says the check itself failed', async () => {
      win = await openConfigWindow();
      await withPhase(win, { state: 'check-failed', reason: 'sin red' });
      expect(cardState()).toBe('error');
      expect(cardTitle()).toBe('No se pudo comprobar');
    });

    it('offers the downloaded package as ready to install', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'ready-to-install',
        version: '9.9.9',
        install: 'manual',
        path: '/home/pi/Downloads/DevBar.AppImage',
        command: null,
      });
      expect(cardState()).toBe('available');
      expect(cardTitle()).toBe('Lista para instalar');
    });

    it('keeps the card neutral until a status arrives', async () => {
      win = await openConfigWindow();
      expect(cardState()).toBeUndefined();
    });
  });

  describe('manual check', () => {
    it('reads "Buscar ahora" next to a refresh icon', async () => {
      win = await openConfigWindow();
      const check = button('check-updates');
      expect(checkLabel()).toBe('Buscar ahora');
      expect(check.querySelector('[data-icon="refresh-cw"]')).not.toBeNull();
    });

    it('restores its own label and icon after the check answers', async () => {
      win = await openConfigWindow();
      const check = button('check-updates');
      check.click();
      expect(checkLabel()).toBe('Buscando…');
      expect(check.disabled).toBe(true);
      await win.settle('checkForUpdates', updateStatus('9.9.9'));
      expect(checkLabel()).toBe('Buscar ahora');
      expect(check.querySelector('[data-icon="refresh-cw"]')).not.toBeNull();
      expect(check.disabled).toBe(false);
      expect(statusText()).toContain('v9.9.9');
    });

    it('keeps its result when the boot read answers afterwards', async () => {
      // The window reads the status once at boot; a manual check issued while
      // that read is still in flight is the FRESHER answer, so the older read
      // landing last must not announce "al día" over it.
      win = await openConfigWindow();
      button('check-updates').click();
      await win.settle('checkForUpdates', updateStatus('9.9.9'));
      await win.settle('getUpdateStatus', updateStatus(null));
      expect(statusText()).toContain('v9.9.9');
    });
  });

  describe('pushed status', () => {
    it('applies a push that lands before the boot read', async () => {
      win = await openConfigWindow();
      await win.push('onUpdateStatus', updateStatus('9.9.9'));
      await win.settle('getUpdateStatus', updateStatus(null));
      expect(statusText()).toContain('v9.9.9');
    });
  });

  describe('pushed phase', () => {
    it('keeps a phase pushed before the boot read over the one it carries', async () => {
      win = await openConfigWindow();
      await win.push('onUpdatePhase', {
        state: 'downloading',
        version: '9.9.9',
        received: 1,
        total: 4,
      });
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      expect(statusText()).toContain('Descargando v9.9.9 — 25 %');
    });
  });

  describe('install button', () => {
    it('reports an in-place install and stays disabled while quitting', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', staged('9.9.9'));
      const apply = button('apply-update');
      apply.click();
      await win.settle('applyUpdate', {
        ok: true,
        inPlace: true,
        quitting: true,
      });
      expect(toastText()).toBe('Instalando y reiniciando…');
      expect(apply.disabled).toBe(true);
    });

    it('leaves a download to the pane instead of claiming it with a toast', async () => {
      // The toast used to say "Descargando…" only AFTER the whole download
      // had finished; the phase pushes now tell the story as it happens.
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      const apply = button('apply-update');
      apply.click();
      await win.settle('applyUpdate', { ok: true, path: DEB });
      expect(toastText()).toBe('');
      expect(apply.disabled).toBe(false);
    });

    it('stays quiet when another download is already running', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      button('apply-update').click();
      await win.settle('applyUpdate', { ok: false, busy: true });
      expect(toastText()).toBe('');
    });

    it('surfaces a failed install', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      button('apply-update').click();
      await win.settle('applyUpdate', { ok: false, error: 'checksum' });
      expect(toastText()).toBe('No se pudo actualizar: checksum');
    });

    it('falls back to a generic reason when none is given', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      button('apply-update').click();
      await win.settle('applyUpdate', { ok: false });
      expect(toastText()).toBe('No se pudo actualizar: desconocido');
    });

    it('stays quiet when the user cancels the install', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      button('apply-update').click();
      await win.settle('applyUpdate', { ok: false, cancelled: true });
      expect(toastText()).toBe('');
    });
  });

  describe('update phases', () => {
    it('says the check failed instead of "al día"', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', {
        ...updateStatus(null),
        phase: { state: 'check-failed', reason: 'GitHub respondió HTTP 403' },
      });
      expect(statusText()).toBe(
        'No se pudo comprobar: GitHub respondió HTTP 403',
      );
      expect(statusText()).not.toContain('Al día');
    });

    it('says it is checking while a manual check runs', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus(null));
      await win.push('onUpdatePhase', { state: 'checking' });
      expect(statusText()).toBe('Buscando actualizaciones…');
    });

    it('shows the percentage, the megabytes and a progress bar', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'downloading',
        version: '9.9.9',
        received: Math.round(18.3 * MB),
        total: Math.round(43.5 * MB),
      });
      expect(statusText()).toBe('Descargando v9.9.9 — 42 % (18,3 / 43,5 MB)');
      expect(progressBar().hidden).toBe(false);
      expect(progressBar().value).toBe(42);
      expect(button('apply-update').disabled).toBe(true);
    });

    it('shows the megabytes alone when the size is unknown', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'downloading',
        version: '9.9.9',
        received: 2 * MB,
        total: null,
      });
      expect(statusText()).toBe('Descargando v9.9.9 — 2,0 MB');
      expect(progressBar().hasAttribute('value')).toBe(false);
    });

    it('hides the progress bar once the download is over', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'downloading',
        version: '9.9.9',
        received: 1,
        total: 2,
      });
      await win.push('onUpdatePhase', { state: 'verifying', version: '9.9.9' });
      expect(statusText()).toBe('Verificando la integridad de v9.9.9…');
      expect(progressBar().hidden).toBe(true);
    });

    it('explains a failed download and offers a retry', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'download-failed',
        version: '9.9.9',
        reason: 'ECONNRESET',
      });
      expect(statusText()).toBe('No se pudo descargar v9.9.9: ECONNRESET');
      expect(button('apply-update').textContent).toBe('Reintentar');
      expect(button('apply-update').disabled).toBe(false);
    });

    it('explains a failed verification and offers a retry', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'verify-failed',
        version: '9.9.9',
        reason: 'el hash no coincide',
      });
      expect(statusText()).toBe(
        'La descarga de v9.9.9 no superó la verificación: el hash no coincide',
      );
      expect(button('apply-update').textContent).toBe('Reintentar');
    });

    it('offers "Instalar ahora" for a downloaded package, with the manual route beside it', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'ready-to-install',
        version: '9.9.9',
        path: DEB,
        install: 'package',
        command: `sudo apt install ${DEB}`,
      });
      expect(statusText()).toBe('v9.9.9 descargada y verificada.');
      expect(button('apply-update').textContent).toBe('Instalar ahora');
      expect(el('update-help').hidden).toBe(false);
      expect(el('update-command').textContent).toBe(`sudo apt install ${DEB}`);
      expect(button('update-copy-command').hidden).toBe(false);
      expect(button('update-open-folder').hidden).toBe(false);
    });

    it('gives exact instructions when the package cannot be installed for the user', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'ready-to-install',
        version: '9.9.9',
        path: DEB,
        install: 'manual',
        command: `sudo apt install ${DEB}`,
      });
      expect(statusText()).toBe('v9.9.9 descargada en /home/pi/Downloads.');
      expect(button('apply-update').style.display).toBe('none');
      expect(el('update-help-text').textContent).toContain('terminal');
      expect(el('update-command').textContent).toBe(`sudo apt install ${DEB}`);
    });

    it('tells an AppImage user where the new image is, with a folder button', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'ready-to-install',
        version: '9.9.9',
        path: '/home/pi/Downloads/DevBar-9.9.9-linux-arm64.AppImage',
        install: 'manual',
        command: null,
      });
      expect(el('update-help-text').textContent).toContain('AppImage');
      expect(el('update-command').hidden).toBe(true);
      expect(button('update-copy-command').hidden).toBe(true);
      expect(button('update-open-folder').hidden).toBe(false);
    });

    it('keeps the restart wording for a staged in-place update', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'ready-to-install',
        version: '9.9.9',
        path: '/staged/DevBar.AppImage',
        install: 'restart',
        command: null,
      });
      expect(statusText()).toContain('descargada, lista para instalar');
      expect(button('apply-update').textContent).toBe(
        'Reiniciar e instalar v9.9.9',
      );
      expect(el('update-help').hidden).toBe(true);
    });

    it('waits for the system password prompt while installing', async () => {
      win = await openConfigWindow();
      await withPhase(win, { state: 'installing', version: '9.9.9' });
      expect(statusText()).toContain('Instalando v9.9.9…');
      expect(button('apply-update').disabled).toBe(true);
    });

    it('keeps the file, the command and a retry after a failed install', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'install-failed',
        version: '9.9.9',
        reason: 'autenticación cancelada',
        path: DEB,
        command: `sudo apt install ${DEB}`,
      });
      expect(statusText()).toBe(
        'No se pudo instalar v9.9.9: autenticación cancelada',
      );
      expect(button('apply-update').textContent).toBe('Reintentar');
      expect(el('update-command').textContent).toBe(`sudo apt install ${DEB}`);
      expect(button('update-copy-command').hidden).toBe(false);
      expect(button('update-open-folder').hidden).toBe(false);
    });

    it('points at the file when a failed install has no command', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'install-failed',
        version: '9.9.9',
        reason: 'no se pudo abrir',
        path: '/Users/me/Downloads/DevBar.dmg',
        command: null,
      });
      expect(el('update-help-text').textContent).toContain(
        '/Users/me/Downloads',
      );
    });

    it('says it is restarting', async () => {
      win = await openConfigWindow();
      await withPhase(win, { state: 'restarting', version: '9.9.9' });
      expect(statusText()).toBe('Reiniciando para instalar v9.9.9…');
    });

    it('ignores a phase about an older release', async () => {
      win = await openConfigWindow();
      await win.settle('getUpdateStatus', updateStatus('9.9.9'));
      await win.push('onUpdatePhase', {
        state: 'download-failed',
        version: '9.9.8',
        reason: 'x',
      });
      expect(statusText()).toContain('Actualización v9.9.9 disponible');
    });

    it('copies the command and confirms it', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'install-failed',
        version: '9.9.9',
        reason: 'x',
        path: DEB,
        command: `sudo apt install ${DEB}`,
      });
      button('update-copy-command').click();
      await win.settle('copyUpdateCommand', { ok: true });
      expect(toastText()).toBe('Comando copiado');
    });

    it('reports a copy that failed', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'install-failed',
        version: '9.9.9',
        reason: 'x',
        path: DEB,
        command: `sudo apt install ${DEB}`,
      });
      button('update-copy-command').click();
      await win.settle('copyUpdateCommand', { ok: false, error: 'no_command' });
      expect(toastText()).toBe('No se pudo copiar el comando');
    });

    it('opens the download folder, and says so when it cannot', async () => {
      win = await openConfigWindow();
      await withPhase(win, {
        state: 'install-failed',
        version: '9.9.9',
        reason: 'x',
        path: DEB,
        command: null,
      });
      button('update-open-folder').click();
      await win.settle('showUpdateDownload', { ok: false, error: 'no_file' });
      expect(toastText()).toBe('No se pudo abrir la carpeta');
    });
  });
});
