// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  loadRendererWindow,
  type RendererWindow,
} from './helpers/renderer-dom.js';
import { installJsdomGaps } from './helpers/logs-dom.js';
import type { PrescriptConfirmContext } from '../src/ipc-contract.js';
import { tipOf } from './helpers/tip.js';

/**
 * `renderer/prescript-confirm.ts` is the gate in front of a pre-script: it
 * asks main what it is being asked to run, then sends back one answer — and
 * exactly one, however many ways the reader finds to give it. The countdown on
 * the default button is the interesting part: it is also a way for the window
 * to answer, so it has to stop the moment a human does.
 */
function context(
  overrides: Partial<PrescriptConfirmContext> = {},
): PrescriptConfirmContext {
  return {
    name: 'migrar',
    command: 'pnpm db:migrate',
    secs: null,
    onTimeout: 'cancel',
    logo: null,
    groupName: null,
    ...overrides,
  };
}

describe('renderer/prescript-confirm.ts', () => {
  let win: RendererWindow | null = null;
  let closed: number;

  beforeEach(() => {
    closed = 0;
    // jsdom refuses to close the top-level window; the window under test calls
    // it whenever it has nothing to ask about.
    Object.defineProperty(window, 'close', {
      configurable: true,
      value: () => {
        closed += 1;
      },
    });
  });

  afterEach(() => {
    win?.close();
    win = null;
    vi.useRealTimers();
  });

  async function openGate(search: string): Promise<RendererWindow> {
    installJsdomGaps();
    window.history.replaceState({}, '', search);
    const opened = await loadRendererWindow({
      html: 'prescript-confirm.html',
      load: () => import('../renderer/prescript-confirm.js'),
      values: { platform: 'macos' },
    });
    win = opened;
    // `theme.ts` reads the settings at import; the gate itself does not.
    await opened.settle('getSettings', { theme: 'auto' });
    return opened;
  }

  function byId(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing #${id}`);
    return el;
  }

  describe('what it asks about', () => {
    it('takes its title, text and buttons from main when they are given', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({
          name: 'DevBar v1.3.0',
          command: '',
          title: 'DevBar v1.3.0 está lista',
          detail: 'Ya está descargada.',
          confirmLabel: 'Reiniciar e instalar',
          cancelLabel: 'Ahora no',
        }),
      );
      expect(byId('pc-title').textContent).toBe('DevBar v1.3.0 está lista');
      expect(byId('pc-detail').textContent).toBe('Ya está descargada.');
      expect(byId('pc-detail').hidden).toBe(false);
      expect(byId('pc-cmd').hidden).toBe(true);
      expect(byId('pc-btn-confirm').textContent).toBe('Reiniciar e instalar');
      expect(byId('pc-btn-cancel').textContent).toBe('Ahora no');
    });

    it('hides what is typed when it asks for a secret', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ kind: 'text', message: 'Password:', secret: true }),
      );
      const field = byId('pc-text') as HTMLInputElement;
      expect(field.hidden).toBe(false);
      expect(field.type).toBe('password');
      expect(field.autocomplete).toBe('off');
    });

    it('shows plain text for an ordinary question', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ kind: 'text', message: 'Name?' }),
      );
      expect((byId('pc-text') as HTMLInputElement).type).toBe('text');
    });

    it('names the script and shows the command it would run', async () => {
      const gate = await openGate('?token=t1');
      expect(gate.argsFor('getPrescriptConfirmContext')).toEqual([['t1']]);
      await gate.settle('getPrescriptConfirmContext', context());
      expect(byId('pc-title').textContent).toBe('¿Ejecutar «migrar»?');
      expect(byId('pc-cmd').textContent).toBe('pnpm db:migrate');
      expect(byId('pc-detail').hidden).toBe(true);
    });

    it('says who launched the run and why it asks first', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({
          launchedBy: 'Claude Code (IA)',
          confirmReason: '<b>Borra</b> la base local',
          requestedBy: { label: 'Claude Code', verified: true },
        }),
      );
      expect(byId('pc-asker').hidden).toBe(false);
      expect(byId('pc-asker').textContent).toBe('Lanzado por Claude Code (IA)');
      expect(byId('pc-reason').hidden).toBe(false);
      expect(byId('pc-reason-text').textContent).toBe(
        '<b>Borra</b> la base local',
      );
      expect(byId('pc-reason-text').children).toHaveLength(0);
    });

    it('hides the reason box when the item gives no reason', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ launchedBy: 'su programación' }),
      );
      expect(byId('pc-reason').hidden).toBe(true);
      expect(byId('pc-asker').textContent).toBe('Lanzado por su programación');
    });

    it('qualifies the name with the group, since two groups may share it', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ groupName: 'Back' }),
      );
      const group = byId('pc-group');
      expect(group.textContent).toBe('Back');
      expect(group.style.display).toBe('');
    });

    it('drops the qualifier when there is no group behind the script', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      expect(byId('pc-group').style.display).toBe('none');
    });

    it('shows the logo it was handed', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ logo: 'data:image/png;base64,AAA' }),
      );
      expect((byId('pc-logo') as HTMLImageElement).src).toBe(
        'data:image/png;base64,AAA',
      );
    });

    it('hides the logo slot when there is none', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context({ logo: null }));
      expect(byId('pc-logo').style.display).toBe('none');
    });

    it('closes itself when it was opened without a token', async () => {
      const gate = await openGate('/');
      expect(closed).toBe(1);
      expect(gate.callCount('getPrescriptConfirmContext')).toBe(0);
    });

    it('closes itself when main no longer knows the token', async () => {
      const gate = await openGate('?token=caducado');
      await gate.settle('getPrescriptConfirmContext', null);
      expect(closed).toBe(1);
    });
  });

  describe('postponing an install', () => {
    const now = new Date(2026, 10, 28, 12, 10);

    async function openInstall(): Promise<RendererWindow> {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({
          title: 'DevBar v1.3.0 está lista',
          confirmLabel: 'Reiniciar e instalar',
          cancelLabel: 'Ahora no',
          postpone: true,
          resumeCounts: { services: 3, actions: 0, workflows: 1 },
          resumeNames: ['Deploy'],
          clickToConfirm: true,
        }),
      );
      return gate;
    }

    const choice = (name: string): HTMLElement => {
      const el = document.querySelector<HTMLElement>(
        `[data-postpone="${name}"]`,
      );
      if (!el) throw new Error(`no choice ${name}`);
      return el;
    };

    it('offers «Posponer…» and opens its view without answering', async () => {
      const gate = await openInstall();
      const later = byId('pc-btn-later');
      expect(later.hidden).toBe(false);
      expect(later.textContent).toContain('Posponer…');
      later.click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([]);
      expect(byId('pc-ask').hidden).toBe(true);
      expect(byId('pc-postpone').hidden).toBe(false);
      expect(byId('pc-postpone-title').textContent).toBe('¿Cuándo la instalo?');
      // It closes at that time: what is unsaved must be saved before.
      expect(
        document
          .querySelector('.pc-postpone-note')
          ?.textContent?.replace(/\s+/g, ' '),
      ).toContain('A esa hora DevBar se cerrará');
      expect(choice('hour').textContent).toContain('13:10');
      expect(choice('tonight').textContent).toContain('22:00');
      expect(choice('tomorrow').textContent).toContain('09:00');
    });

    it('exposes the choices as one radio group, moved through with the arrows', async () => {
      await openInstall();
      byId('pc-btn-later').click();
      const radios = Array.from(
        document.querySelectorAll<HTMLElement>('[data-postpone]'),
      );
      expect(radios.map((r) => r.getAttribute('role'))).toEqual([
        'radio',
        'radio',
        'radio',
        'radio',
      ]);
      expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual([
        'false',
        'false',
        'false',
        'false',
      ]);
      // One tab stop for the whole group.
      expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
      radios[0]?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      expect(document.activeElement).toBe(radios[1]);
      expect(radios[1]?.getAttribute('aria-checked')).toBe('true');
      expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
      radios[1]?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      expect(radios[0]?.getAttribute('aria-checked')).toBe('true');
      radios[0]?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
      expect(radios[3]?.getAttribute('aria-checked')).toBe('true');
      // Arrowing onto «Otra hora» keeps the focus in the group…
      expect(document.activeElement).toBe(radios[3]);
      // …a click on it moves to the time input.
      radios[3]?.click();
      expect(document.activeElement).toBe(byId('pc-other-time'));
    });

    it('calls «Esta noche» «Mañana por la noche» once 22:00 has passed', async () => {
      await openInstall();
      vi.setSystemTime(new Date(2026, 10, 28, 23, 0));
      byId('pc-btn-later').click();
      expect(choice('tonight').textContent).toContain('Mañana por la noche');
      expect(choice('tonight').textContent).toContain('22:00');
      byId('pc-btn-back').click();
      vi.setSystemTime(now);
      byId('pc-btn-later').click();
      expect(choice('tonight').textContent).toContain('Esta noche');
    });

    it('calls «Mañana» «Esta mañana» after midnight, at the coming 09:00', async () => {
      await openInstall();
      vi.setSystemTime(new Date(2026, 10, 28, 2, 0));
      byId('pc-btn-later').click();
      expect(choice('tomorrow').textContent).toContain('Esta mañana');
      expect(choice('tomorrow').textContent).toContain('09:00');
      byId('pc-btn-back').click();
      vi.setSystemTime(now);
      byId('pc-btn-later').click();
      expect(choice('tomorrow').textContent).toContain('Mañana');
      expect(choice('tomorrow').textContent).not.toContain('Esta mañana');
    });

    it('moves the focus into the choices, and back to «Posponer…»', async () => {
      await openInstall();
      byId('pc-btn-later').click();
      expect(document.activeElement).toBe(choice('hour'));
      choice('tomorrow').click();
      byId('pc-btn-back').click();
      expect(document.activeElement).toBe(byId('pc-btn-later'));
      byId('pc-btn-later').click();
      // The checked choice is the one to land on.
      expect(document.activeElement).toBe(choice('tomorrow'));
    });

    it('asks for a time before scheduling', async () => {
      const gate = await openInstall();
      byId('pc-btn-later').click();
      byId('pc-btn-schedule').click();
      expect(byId('pc-postpone-error').hidden).toBe(false);
      expect(byId('pc-postpone-error').textContent).toBe(
        'Elige una hora primero',
      );
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([]);
    });

    it('schedules the chosen time', async () => {
      const gate = await openInstall();
      byId('pc-btn-later').click();
      choice('tonight').click();
      byId('pc-btn-schedule').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        [
          't1',
          'later',
          { at: new Date(2026, 10, 28, 22, 0).getTime(), resume: true },
        ],
      ]);
    });

    it('takes a new answer when main refuses the time it was sent', async () => {
      const gate = await openInstall();
      byId('pc-btn-later').click();
      choice('hour').click();
      byId('pc-btn-schedule').click();
      await gate.fail(
        'resolvePrescriptConfirm',
        new Error('Invalid IPC postponed install time'),
      );
      expect(byId('pc-postpone-error').hidden).toBe(false);
      expect(byId('pc-postpone-error').textContent).toBe(
        'Esa hora ya no vale: elige otra',
      );
      vi.setSystemTime(new Date(2026, 10, 28, 12, 20));
      byId('pc-btn-schedule').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toHaveLength(2);
      expect(gate.argsFor('resolvePrescriptConfirm')[1]).toEqual([
        't1',
        'later',
        { at: new Date(2026, 10, 28, 13, 20).getTime(), resume: true },
      ]);
    });

    it('takes another time from the time input it reveals', async () => {
      const gate = await openInstall();
      byId('pc-btn-later').click();
      const input = byId('pc-other-time') as HTMLInputElement;
      expect(input.hidden).toBe(true);
      choice('other').click();
      expect(input.hidden).toBe(false);
      input.value = '08:30';
      byId('pc-btn-schedule').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        [
          't1',
          'later',
          { at: new Date(2026, 10, 29, 8, 30).getTime(), resume: true },
        ],
      ]);
    });

    it('offers to bring back what runs, checked, saying how much', async () => {
      const gate = await openInstall();
      const resume = byId('pc-resume-check') as HTMLInputElement;
      expect(byId('pc-resume').hidden).toBe(false);
      expect(resume.checked).toBe(true);
      expect(byId('pc-resume').textContent).toContain(
        'Volver a iniciar lo que esté en marcha',
      );
      expect(byId('pc-resume-hint').textContent).toBe('3 servicios, «Deploy»');
      byId('pc-btn-confirm').dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 1 }),
      );
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'confirm', { resume: true }],
      ]);
    });

    it('names at most three re-runs, saying how many more', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({
          postpone: true,
          resumeCounts: { services: 0, actions: 3, workflows: 2 },
          resumeNames: ['Build', 'Lint', 'Test', 'Deploy', 'Seed'],
        }),
      );
      expect(byId('pc-resume-hint').textContent).toBe(
        '«Build», «Lint», «Test» y 2 más',
      );
      // Clamped to one line: the whole text stays in its tooltip.
      expect(tipOf(byId('pc-resume-hint'))).toBe(
        '«Build», «Lint», «Test» y 2 más',
      );
    });

    it('sends the unchecked choice with a postponed install too', async () => {
      const gate = await openInstall();
      (byId('pc-resume-check') as HTMLInputElement).checked = false;
      byId('pc-btn-later').click();
      choice('tomorrow').click();
      byId('pc-btn-schedule').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        [
          't1',
          'later',
          { at: new Date(2026, 10, 29, 9, 0).getTime(), resume: false },
        ],
      ]);
    });

    it('goes back to the first view with «Volver»', async () => {
      const gate = await openInstall();
      byId('pc-btn-later').click();
      byId('pc-btn-back').click();
      expect(byId('pc-ask').hidden).toBe(false);
      expect(byId('pc-postpone').hidden).toBe(true);
      byId('pc-btn-cancel').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'cancel'],
      ]);
    });
  });

  describe('the answer it sends back', () => {
    it('confirms from the confirm button', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      byId('pc-btn-confirm').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'confirm'],
      ]);
    });

    it('has no «Posponer…» nor «Volver a iniciar…» for a script', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      expect(byId('pc-btn-later').hidden).toBe(true);
      expect(byId('pc-resume').hidden).toBe(true);
    });

    it('cancels from the cancel button', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      byId('pc-btn-cancel').click();
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'cancel'],
      ]);
    });

    it('takes Enter as yes and Escape as no', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'confirm'],
      ]);
    });

    it('takes only a click as yes when it asks to install', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ clickToConfirm: true }),
      );
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'cancel'],
      ]);
    });

    it('ignores the keyboard on its yes button when only a click may answer', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ clickToConfirm: true }),
      );
      const yes = byId('pc-btn-confirm');
      // Enter or Space on the focused button: a click with no pointer behind it.
      yes.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
      yes.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'confirm'],
      ]);
    });

    it('takes no yes, only a no, before it shows what it asks', async () => {
      const gate = await openGate('?token=t1');
      byId('pc-btn-confirm').dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 1 }),
      );
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'cancel'],
      ]);
    });

    it('ignores Enter before it knows what it is asking', async () => {
      const gate = await openGate('?token=t1');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
    });

    it('ignores a key that means neither', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
    });

    it('answers once, however many times it is pressed', async () => {
      const gate = await openGate('?token=t1');
      await gate.settle('getPrescriptConfirmContext', context());
      byId('pc-btn-confirm').click();
      byId('pc-btn-cancel').click();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(gate.argsFor('resolvePrescriptConfirm')).toEqual([
        ['t1', 'confirm'],
      ]);
    });

    it('sends nothing at all without a token to answer for', async () => {
      const gate = await openGate('/');
      byId('pc-btn-confirm').click();
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(0);
    });
  });

  describe('the countdown on the default button', () => {
    /**
     * Only the interval is faked. `loadRendererWindow` and every `settle`
     * drain the microtask queue through a real `setTimeout(0)`, so faking that
     * too would hang the window before it ever asked its question.
     */
    async function openWithCountdown(
      secs: number | null,
      onTimeout: 'confirm' | 'cancel' = 'cancel',
    ): Promise<RendererWindow> {
      const gate = await openGate('?token=t1');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await gate.settle(
        'getPrescriptConfirmContext',
        context({ secs, onTimeout }),
      );
      return gate;
    }

    it('counts down on the button the timeout would press', async () => {
      await openWithCountdown(3, 'confirm');
      const confirm = byId('pc-btn-confirm');
      expect(confirm.textContent).toBe('Ejecutar (3s)');
      expect(byId('pc-btn-cancel').textContent?.trim()).toBe('Cancelar');
      vi.advanceTimersByTime(1000);
      expect(confirm.textContent).toBe('Ejecutar (2s)');
    });

    it('counts down on the cancel button when that is the default', async () => {
      await openWithCountdown(2, 'cancel');
      expect(byId('pc-btn-cancel').textContent).toBe('Cancelar (2s)');
      expect(byId('pc-btn-confirm').textContent?.trim()).toBe('Ejecutar');
    });

    it('stops at zero and leaves the plain label behind', async () => {
      await openWithCountdown(1, 'cancel');
      const cancel = byId('pc-btn-cancel');
      vi.advanceTimersByTime(1000);
      expect(cancel.textContent).toBe('Cancelar');
      vi.advanceTimersByTime(5000);
      expect(cancel.textContent).toBe('Cancelar');
    });

    it('leaves both labels alone when nothing will time out', async () => {
      await openWithCountdown(null);
      vi.advanceTimersByTime(3000);
      expect(byId('pc-btn-cancel').textContent?.trim()).toBe('Cancelar');
      expect(byId('pc-btn-confirm').textContent?.trim()).toBe('Ejecutar');
    });

    it('stops counting the moment a human answers', async () => {
      const gate = await openWithCountdown(9, 'cancel');
      const cancel = byId('pc-btn-cancel');
      byId('pc-btn-confirm').click();
      const frozen = cancel.textContent;
      vi.advanceTimersByTime(3000);
      expect(cancel.textContent).toBe(frozen);
      expect(gate.callCount('resolvePrescriptConfirm')).toBe(1);
    });
  });
});
