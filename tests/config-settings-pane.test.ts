// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  answerBystanderSettingsReads,
  openConfigWindow,
} from './helpers/config-window.js';
import type { RendererWindow } from './helpers/renderer-dom.js';
import type { GlobalSettings } from '../src/domain-types.js';

function settings(extra: Partial<GlobalSettings> = {}): GlobalSettings {
  return {
    autostart: true,
    theme: 'dark',
    silenceWarnings: true,
    silenceErrors: false,
    maxLogLines: 1234,
    notifySuccess: false,
    showHiddenGroupsFold: false,
    showHiddenWorkflowsFold: true,
    autoUpdate: false,
    resumeWindow: '10m',
    interactiveTerminal: true,
    mcp: {
      enabled: false,
      transport: 'stdio',
      auditRetentionDays: 30,
      escalationMinSeconds: 60,
      autonomyMaxHours: 0,
      askDefaultTimeoutSecs: 60,
    },
    ...extra,
  };
}

function input(id: string): HTMLInputElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLInputElement)) throw new Error(`no #${id}`);
  return el;
}

function click(id: string): void {
  document
    .getElementById(id)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function themeButton(value: string): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(
    `.theme-opt[data-theme-value="${value}"]`,
  );
  if (!el) throw new Error(`no theme option ${value}`);
  return el;
}

function toastText(): string {
  return document.getElementById('toast')?.textContent ?? '';
}

function hintText(id: string): string {
  return document.getElementById(id)?.textContent ?? '';
}

/** The visible label of the button, without its trailing icon glyph. */
function notifSettingsLabel(): string {
  return (
    document.querySelector('#open-notification-settings .btn-label')
      ?.textContent ?? ''
  );
}

describe('renderer/config/settings-pane.ts', () => {
  let win: RendererWindow | null = null;

  afterEach(() => {
    win?.close();
    win = null;
  });

  // These two run FIRST on purpose: a `focus` event reaches every window this
  // file has already loaded, and only a window whose settings never loaded
  // re-reads them. Keeping them at the top means no earlier instance is still
  // waiting on a read, so the call counts below are exact.
  describe('focus retry', () => {
    it('does not re-read once the settings are loaded', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const before = win.callCount('getSettings');
      window.dispatchEvent(new Event('focus'));
      expect(win.callCount('getSettings')).toBe(before);
    });

    it('blocks the controls and re-reads on the next focus when the read fails', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.fail('getSettings', new Error('store locked'));
      expect(toastText()).toContain('store locked');
      // Blocked: a change must not persist the controls' stale HTML defaults.
      input('set-autostart').dispatchEvent(new Event('change'));
      expect(win.callCount('saveSettings')).toBe(0);
      const before = win.callCount('getSettings');
      window.dispatchEvent(new Event('focus'));
      expect(win.callCount('getSettings')).toBe(before + 1);
      await win.settle('getSettings', settings());
      expect(input('set-autostart').checked).toBe(true);
    });
  });

  describe('loading', () => {
    it('applies every stored value to its control', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      expect(input('set-autostart').checked).toBe(true);
      expect(input('set-silence-warnings').checked).toBe(true);
      expect(input('set-silence-errors').checked).toBe(false);
      expect(input('set-max-log-lines').value).toBe('1234');
      expect(input('set-notify-success').checked).toBe(false);
      expect(input('set-show-hidden-groups-fold').checked).toBe(false);
      expect(input('set-show-hidden-workflows-fold').checked).toBe(true);
      expect(input('set-auto-update').checked).toBe(false);
      expect(themeButton('dark').getAttribute('aria-pressed')).toBe('true');
      expect(themeButton('auto').getAttribute('aria-pressed')).toBe('false');
    });

    it('falls back to the built-in log limit and to the auto theme', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', {
        maxLogLines: null,
        theme: null,
        notifySuccess: true,
      });
      expect(input('set-max-log-lines').value).not.toBe('');
      expect(themeButton('auto').getAttribute('aria-pressed')).toBe('true');
      expect(input('set-notify-success').checked).toBe(true);
      expect(input('set-show-hidden-groups-fold').checked).toBe(true);
      expect(input('set-show-hidden-workflows-fold').checked).toBe(false);
      expect(input('set-auto-update').checked).toBe(true);
    });
  });

  describe('the resume window', () => {
    const select = (): HTMLSelectElement => {
      const el = document.getElementById('set-resume-window');
      if (!(el instanceof HTMLSelectElement)) throw new Error('no select');
      return el;
    };

    it('offers every window, shows the stored one and holds while loading', async () => {
      win = await openConfigWindow();
      expect(select().disabled).toBe(true);
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings({ resumeWindow: '4h' }));
      expect(select().disabled).toBe(false);
      expect(select().value).toBe('4h');
      expect(
        [...select().options].map((o) =>
          o.textContent?.replace(/\s+/g, ' ').trim(),
        ),
      ).toEqual([
        'Nunca',
        'Si vuelves a abrir DevBar en 10 minutos',
        'Si vuelves a abrir DevBar en 30 minutos',
        'Si vuelves a abrir DevBar en 1 hora',
        'Si vuelves a abrir DevBar en 4 horas',
        'Si vuelves a abrir DevBar en 24 horas',
        'Siempre',
      ]);
    });

    it('saves a new window with the other settings', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      select().value = 'never';
      select().dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings').at(-1)?.[0]).toMatchObject({
        resumeWindow: 'never',
      });
    });
  });

  describe('instant-save controls', () => {
    it('persists every control together and says so', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-autostart').checked = false;
      input('set-autostart').dispatchEvent(new Event('change'));
      expect(win.callCount('saveSettings')).toBe(1);
      await win.settle('saveSettings', settings());
      expect(toastText()).toBe('Ajustes guardados');
    });

    it('shows the interactive terminal on and saves it off', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-interactive-terminal');
      expect(toggle.checked).toBe(true);
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings').at(-1)?.[0]).toMatchObject({
        interactiveTerminal: false,
      });
    });

    it('puts the stored values back and says so when a save fails', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      const reads = win.callCount('getSettings');
      await win.fail('saveSettings', new Error('disk full'));
      expect(toastText()).toContain('disk full');
      expect(toastText(), 'nothing is restored yet').not.toContain(
        'se muestran los guardados',
      );
      expect(toggle.disabled, 'no edit may be lost to the reload').toBe(true);
      expect(win.callCount('getSettings')).toBe(reads + 1);
      await win.settle('getSettings', settings());
      expect(toggle.checked).toBe(false);
      expect(toggle.disabled).toBe(false);
      expect(toastText()).toContain('se muestran los guardados');
    });

    it('holds the log limit stepper while the stored settings are read back', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      const steppers = [
        ...(input('set-max-log-lines')
          .closest('.num-stepper')
          ?.querySelectorAll<HTMLButtonElement>('button') ?? []),
      ];
      expect(steppers.length).toBeGreaterThan(0);
      expect(steppers.every((button) => button.disabled)).toBe(true);
      await win.settle('getSettings', settings());
      expect(steppers.some((button) => !button.disabled)).toBe(true);
    });

    it('holds the theme buttons too while the stored settings are read back', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      expect(themeButton('light').disabled).toBe(true);
      await win.settle('getSettings', settings());
      expect(themeButton('light').disabled).toBe(false);
    });

    it('lets the newest read win over an older one that answers late', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      window.dispatchEvent(new Event('focus'));
      await win.settleNewest('getSettings', settings({ autoUpdate: true }));
      expect(toggle.checked).toBe(true);
      await win.settle('getSettings', settings());
      expect(toggle.checked, 'the stale read changes nothing').toBe(true);
      expect(toggle.disabled).toBe(false);
    });

    it('keeps the theme out of the other settings when they save', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings')[0]?.[0]).not.toHaveProperty('theme');
    });

    it('takes the newest read as the outcome of one it overtook', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      window.dispatchEvent(new Event('focus'));
      await win.settleNewest('getSettings', settings());
      await win.settle('getSettings', settings());
      expect(toastText()).toContain('se muestran los guardados');
    });

    it('shows a setting changed elsewhere, so a later save keeps it', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings({ autostart: true }));
      await win.push('onSettingsChange', settings({ autostart: false }));
      expect(input('set-autostart').checked).toBe(false);
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings')[0]?.[0]).toMatchObject({
        autostart: false,
        autoUpdate: true,
      });
    });

    it('claims no success for a save a newer one overtook', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-auto-update').checked = true;
      input('set-auto-update').dispatchEvent(new Event('change'));
      input('set-autostart').checked = false;
      input('set-autostart').dispatchEvent(new Event('change'));
      await win.settle('saveSettings', settings());
      expect(toastText()).not.toBe('Ajustes guardados');
      await win.settleNewest('saveSettings', settings());
      expect(toastText()).toBe('Ajustes guardados');
    });

    it('keeps the controls held until a read succeeds', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      await win.fail('getSettings', new Error('store locked'));
      expect(toggle.disabled, 'an edit now would never be saved').toBe(true);
      // Windows earlier tests left unloaded re-read too; this one's is newest.
      window.dispatchEvent(new Event('focus'));
      await win.settleNewest('getSettings', settings());
      expect(toggle.disabled).toBe(false);
    });

    it('claims no restore when the read back fails too', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      await win.fail('saveSettings', new Error('disk full'));
      await win.fail('getSettings', new Error('store locked'));
      expect(toastText()).toContain('store locked');
      expect(toastText()).not.toContain('se muestran los guardados');
    });

    it('lets a newer change keep the controls when an older save fails', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      input('set-autostart').checked = false;
      input('set-autostart').dispatchEvent(new Event('change'));
      const reads = win.callCount('getSettings');
      expect(
        win.argsFor('saveSettings')[1]?.[0],
        'the newer save carries both changes',
      ).toMatchObject({ autoUpdate: true, autostart: false });
      await win.settleNewest(
        'saveSettings',
        settings({ autoUpdate: true, autostart: false }),
      );
      await win.fail('saveSettings', new Error('disk full'));
      expect(
        win.callCount('getSettings'),
        'the older failure must not reload over the newer save',
      ).toBe(reads);
      expect(toggle.checked).toBe(true);
    });

    it('persists the log limit on change and on blur', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const field = input('set-max-log-lines');
      field.value = '';
      field.dispatchEvent(new Event('change'));
      field.dispatchEvent(new Event('blur'));
      expect(win.callCount('saveSettings')).toBe(2);
    });

    it('persists the hidden groups fold switch', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-show-hidden-groups-fold');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings')[0]?.[0]).toMatchObject({
        showHiddenGroupsFold: true,
      });
    });

    it('persists the hidden workflows fold switch, under the groups one', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-show-hidden-workflows-fold');
      expect(toggle.closest('label')?.textContent?.trim()).toBe(
        'Mostrar workflows ocultos plegados',
      );
      const groups = input('set-show-hidden-groups-fold').closest('label');
      expect(groups?.nextElementSibling).toBe(toggle.closest('label'));
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings')[0]?.[0]).toMatchObject({
        showHiddenWorkflowsFold: false,
      });
    });

    it('persists the automatic updates switch', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      const toggle = input('set-auto-update');
      expect(toggle.closest('label')?.textContent).toContain(
        'Actualizar automáticamente',
      );
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      expect(win.argsFor('saveSettings')[0]?.[0]).toMatchObject({
        autoUpdate: true,
      });
    });

    describe('log limit stepper', () => {
      function stepButton(label: string): HTMLButtonElement {
        const found = document.querySelector<HTMLButtonElement>(
          `.num-stepper button[aria-label="${label}"]`,
        );
        if (!found) throw new Error(`no ${label} button`);
        return found;
      }

      async function loadedWith(maxLogLines: number): Promise<void> {
        win = await openConfigWindow();
        await answerBystanderSettingsReads(win);
        await win.settle('getSettings', settings({ maxLogLines }));
      }

      it('steps by 100 onto the grid and saves each step', async () => {
        await loadedWith(1234);
        stepButton('Más líneas').click();
        expect(input('set-max-log-lines').value).toBe('1300');
        stepButton('Menos líneas').click();
        stepButton('Menos líneas').click();
        expect(input('set-max-log-lines').value).toBe('1100');
        expect(win?.argsFor('saveSettings').at(-1)?.[0]).toMatchObject({
          maxLogLines: 1100,
        });
        expect(win?.callCount('saveSettings')).toBe(3);
      });

      it('stops at 100 and at 50000, disabling the button that would pass them', async () => {
        await loadedWith(200);
        stepButton('Menos líneas').click();
        expect(input('set-max-log-lines').value).toBe('100');
        expect(stepButton('Menos líneas').disabled).toBe(true);
        await win?.settle('saveSettings', settings());
        win?.close();
        await loadedWith(49_950);
        stepButton('Más líneas').click();
        expect(input('set-max-log-lines').value).toBe('50000');
        expect(stepButton('Más líneas').disabled).toBe(true);
      });

      it('clamps a typed value into range before saving it', async () => {
        await loadedWith(1000);
        const field = input('set-max-log-lines');
        field.value = '99999';
        field.dispatchEvent(new Event('change'));
        expect(field.value).toBe('50000');
        expect(win?.argsFor('saveSettings')[0]?.[0]).toMatchObject({
          maxLogLines: 50_000,
        });
      });

      it('steps with the arrow keys and saves when the field is left', async () => {
        await loadedWith(1000);
        const field = input('set-max-log-lines');
        field.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }),
        );
        expect(field.value).toBe('1100');
        field.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }),
        );
        field.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }),
        );
        expect(field.value).toBe('900');
        expect(win?.callCount('saveSettings')).toBe(0);
        field.dispatchEvent(new Event('blur'));
        expect(win?.argsFor('saveSettings')[0]?.[0]).toMatchObject({
          maxLogLines: 900,
        });
      });

      it('names the unit beside the number', async () => {
        await loadedWith(1000);
        expect(
          document.querySelector('.num-stepper .num-stepper-suffix')
            ?.textContent,
        ).toBe('líneas');
      });
    });

    it('persists the silence and notification toggles', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings());
      input('set-notify-success').dispatchEvent(new Event('change'));
      input('set-silence-warnings').dispatchEvent(new Event('change'));
      input('set-silence-errors').dispatchEvent(new Event('change'));
      expect(win.callCount('saveSettings')).toBe(3);
    });
  });

  describe('theme picker', () => {
    it('marks the clicked theme and persists only that patch', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings({ theme: 'auto' }));
      themeButton('light').click();
      expect(themeButton('light').getAttribute('aria-pressed')).toBe('true');
      expect(win.callCount('saveSettings')).toBe(1);
      await win.settle('saveSettings', settings());
      expect(themeButton('light').classList.contains('is-on')).toBe(true);
    });

    it('ignores a click before the settings are loaded', async () => {
      win = await openConfigWindow();
      themeButton('light').click();
      expect(win.callCount('saveSettings')).toBe(0);
    });

    it('rolls back to the previous theme when the save is rejected', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings({ theme: 'auto' }));
      themeButton('dark').click();
      await win.fail('saveSettings', new Error('disk full'));
      expect(themeButton('auto').getAttribute('aria-pressed')).toBe('true');
      expect(toastText()).toContain('se ha restaurado el anterior');
    });

    it('lets a newer click keep the control when an older save fails', async () => {
      win = await openConfigWindow();
      await answerBystanderSettingsReads(win);
      await win.settle('getSettings', settings({ theme: 'auto' }));
      themeButton('dark').click();
      themeButton('light').click();
      await win.settleNewest('saveSettings', settings({ theme: 'light' }));
      await win.fail('saveSettings', new Error('disk full'));
      expect(
        themeButton('light').getAttribute('aria-pressed'),
        'the older failure must not revert the newer selection',
      ).toBe('true');
    });
  });

  describe('notification helpers', () => {
    it('confirms the test banner', async () => {
      win = await openConfigWindow();
      click('test-notification');
      await win.settle('testNotification', { ok: true });
      expect(toastText()).toBe('Banner de prueba mostrado');
    });

    it('gives the macOS route when the system panel will not open', async () => {
      win = await openConfigWindow('darwin');
      click('open-notification-settings');
      await win.settle('openNotificationSettings', { ok: false });
      expect(toastText()).toContain('en macOS');
    });

    it('gives the Windows route when the system panel will not open', async () => {
      win = await openConfigWindow('win32');
      click('open-notification-settings');
      await win.settle('openNotificationSettings', { ok: false });
      expect(toastText()).toContain('en Windows');
    });

    it('gives the desktop-environment route on Linux', async () => {
      win = await openConfigWindow('linux');
      click('open-notification-settings');
      await win.settle('openNotificationSettings', { ok: false });
      expect(toastText()).toContain('en GNOME');
    });

    it('stays quiet when the system panel opens', async () => {
      win = await openConfigWindow();
      click('open-notification-settings');
      await win.settle('openNotificationSettings', { ok: true });
      expect(toastText()).toBe('');
    });
  });

  describe('tray popover position', () => {
    it('labels the button «Restablecer posición» with its own icon', async () => {
      win = await openConfigWindow();
      const button = document.getElementById('reset-tray-position-config');
      expect(button?.textContent?.replace(/\s+/g, ' ').trim()).toContain(
        'Restablecer posición',
      );
      expect(
        button?.querySelector('[data-icon="locate-fixed"]'),
      ).not.toBeNull();
    });

    it('puts a pinned popover back by the tray icon', async () => {
      win = await openConfigWindow();
      click('reset-tray-position-config');
      expect(win.callCount('resetTrayPosition')).toBe(1);
      await win.settle('resetTrayPosition', { ok: true });
      expect(toastText()).toBe('El panel vuelve a abrirse junto al icono');
    });

    it('says so when main could not reset it', async () => {
      win = await openConfigWindow();
      click('reset-tray-position-config');
      await win.fail('resetTrayPosition', new Error('sin ventana'));
      expect(toastText()).toContain('sin ventana');
    });
  });

  describe('per-OS copy', () => {
    it('names the macOS login items and notification panel', async () => {
      win = await openConfigWindow('darwin');
      expect(hintText('autostart-hint')).toContain('Login Items');
      expect(hintText('notif-hint')).toContain('macOS pide permiso');
      expect(hintText('notif-hint')).toContain(
        'Ajustes del sistema → Notificaciones',
      );
      expect(notifSettingsLabel()).toBe('Abrir ajustes');
    });

    it('says that on macOS only an unexpected close brings the services back', async () => {
      win = await openConfigWindow('darwin');
      expect(hintText('resume-window-hint')).toContain(
        'Solo tras un cierre inesperado',
      );
      expect(hintText('resume-window-hint')).toContain(
        'cierra DevBar como «Salir»',
      );
    });

    it('keeps the shutdown and logout in the resume hint on Windows and Linux', async () => {
      for (const platform of ['win32', 'linux'] as const) {
        win = await openConfigWindow(platform);
        expect(hintText('resume-window-hint')).toContain(
          'Tras apagar el equipo, cerrar sesión o un cierre',
        );
        win.close();
        win = null;
      }
    });

    it('names the Windows Run key and Settings app', async () => {
      win = await openConfigWindow('win32');
      expect(hintText('autostart-hint')).toContain('clave Run');
      expect(hintText('notif-hint')).toContain(
        'Configuración → Sistema → Notificaciones',
      );
      expect(notifSettingsLabel()).toBe('Abrir Configuración');
    });

    it('keeps the external-link icon on the settings button', async () => {
      win = await openConfigWindow('win32');
      expect(
        document.querySelector(
          '#open-notification-settings [data-icon="external-link"]',
        ),
      ).not.toBeNull();
    });

    it('names the XDG autostart and leaves the desktop panel generic', async () => {
      win = await openConfigWindow('linux');
      expect(hintText('autostart-hint')).toContain('XDG');
      expect(hintText('notif-hint')).toContain('GNOME');
      expect(notifSettingsLabel()).toBe('Abrir ajustes');
    });
  });
});
