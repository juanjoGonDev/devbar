// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openConfigWindow } from './helpers/config-window.js';
import type { RendererWindow } from './helpers/renderer-dom.js';

async function openReport(): Promise<{
  win: RendererWindow;
  dlg: HTMLDialogElement;
}> {
  const win = await openConfigWindow();
  document
    .getElementById('report-issue')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const dlg = document.querySelector(
    'dialog.modal-report',
  ) as HTMLDialogElement;
  return { win, dlg };
}

/** gh's way: this open's report in, then «Publicar en GitHub». */
async function publishWithGh(
  win: RendererWindow,
  dlg: HTMLDialogElement,
): Promise<void> {
  await win.settle('reportPreview', {
    ok: true,
    text: 'REPORT',
    errors: 0,
    warnings: 0,
    ghBody: 'REPORT',
    title: 'T',
  });
  dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
}

const click = (dlg: HTMLDialogElement, selector: string): void =>
  dlg.querySelector<HTMLElement>(selector)?.click();
const body = (dlg: HTMLDialogElement): HTMLTextAreaElement | null =>
  dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
const statusOf = (dlg: HTMLDialogElement): string =>
  dlg.querySelector('[data-status]')?.textContent ?? '';

const summary = (dlg: HTMLDialogElement): string =>
  dlg.querySelector('[data-summary]')?.textContent ?? '';

describe('renderer/report-modal.ts', () => {
  let win: RendererWindow | null = null;

  afterEach(() => {
    vi.restoreAllMocks();
    win?.close();
    win = null;
  });

  describe('the report a notice opens', () => {
    async function openFromNotice(): Promise<{
      win: RendererWindow;
      dlg: HTMLDialogElement;
    }> {
      const opened = await openConfigWindow();
      await opened.push('onConfigGoto', 'report:s1');
      const dlg = document.querySelector(
        'dialog.modal-report',
      ) as HTMLDialogElement;
      return { win: opened, dlg };
    }
    const origin = (dlg: HTMLDialogElement): HTMLElement | null =>
      dlg.querySelector<HTMLElement>('[data-origin]');

    it('asks main for that report and says an assistant wrote it', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      expect(opened.dlg.open).toBe(true);
      expect(win.argsFor('reportPreview')).toEqual([['s1']]);
      await win.settle('reportPreview', {
        ok: true,
        text: 'R',
        ghBody: 'R',
        title: 'T',
        origin: { kind: 'assistant', client: 'Claude Code' },
      });
      expect(origin(opened.dlg)?.hidden).toBe(false);
      const text = origin(opened.dlg)?.textContent?.replace(/\s+/g, ' ');
      expect(text).toContain('«Claude Code» ha detectado un problema');
      expect(text).toContain(
        'Su descripción la ha escrito una IA y no está verificada',
      );
    });

    it('says DevBar detected the error it reports', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportPreview', {
        ok: true,
        text: 'R',
        ghBody: 'R',
        title: 'T',
        origin: { kind: 'error' },
      });
      expect(origin(opened.dlg)?.textContent).toContain(
        'DevBar ha detectado un error',
      );
    });

    it('publishes the title the user reviewed, with that report', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportGhAvailable', true);
      await win.settle('reportPreview', {
        ok: true,
        text: 'R',
        ghBody: 'R',
        title: 'Propuesto',
        origin: { kind: 'error' },
      });
      click(opened.dlg, '[data-tab="edit"]');
      const title =
        opened.dlg.querySelector<HTMLInputElement>('[data-gh-title]');
      expect(title?.value).toBe('Propuesto');
      if (title) title.value = 'Corregido';
      click(opened.dlg, '[data-github]');
      expect(win.argsFor('reportIssue')).toEqual([
        [{ viaGh: true, body: 'R', title: 'Corregido', subject: 's1' }],
      ]);
    });

    it('publishes nothing without a title, and opens the editor on it', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportGhAvailable', true);
      await win.settle('reportPreview', { ok: true, text: 'R', ghBody: 'R' });
      // Elsewhere, so the check below proves the refusal moved the focus.
      opened.dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
      click(opened.dlg, '[data-github]');
      expect(win.callCount('reportIssue')).toBe(0);
      expect(statusOf(opened.dlg)).toContain('El título está vacío');
      expect(
        opened.dlg
          .querySelector('[data-tab="edit"]')
          ?.getAttribute('aria-selected'),
      ).toBe('true');
      expect(document.activeElement).toBe(
        opened.dlg.querySelector('[data-gh-title]'),
      );
    });

    it('copies it, and opens GitHub on it without gh, as shown', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportGhAvailable', false);
      await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
      click(opened.dlg, '[data-copy]');
      await win.settle('copyReport', { ok: true });
      click(opened.dlg, '[data-github]');
      expect(win.argsFor('copyReport')).toEqual([['s1', 'R']]);
      expect(win.argsFor('reportIssue')).toEqual([
        [{ viaGh: false, body: 'R', title: 'T', subject: 's1' }],
      ]);
    });

    it('goes back to a plain report when opened from «Reportar un fallo»', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportPreview', {
        ok: true,
        text: 'R',
        title: 'T',
        origin: { kind: 'error' },
      });
      opened.dlg.close();
      document
        .getElementById('report-issue')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(win.argsFor('reportPreview').at(-1)).toEqual([undefined]);
      expect(origin(opened.dlg)?.hidden).toBe(true);
    });
  });

  describe('another report opened over this one', () => {
    /** A plain report whose text the user edited. */
    async function editedReport() {
      const opened = await openReport();
      win = opened.win;
      await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
      const text = body(opened.dlg);
      if (text) text.value = 'R, editado';
      return { win: opened.win, text };
    }

    it('asks before it replaces edited text, and keeps the text on a no', async () => {
      const { win: opened, text } = await editedReport();
      const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);

      await opened.push('onConfigGoto', 'report:s2');
      expect(ask).toHaveBeenCalledWith(
        'Tienes cambios sin guardar en este reporte. ¿Abrir el otro y descartarlos?',
      );
      expect(opened.argsFor('reportPreview')).toEqual([[undefined]]);
      expect(text?.value).toBe('R, editado');

      ask.mockReturnValue(true);
      await opened.push('onConfigGoto', 'report:s2');
      expect(opened.argsFor('reportPreview').at(-1)).toEqual(['s2']);
      expect(text?.value).toBe('');
    });

    it('keeps the edited text, without asking, when the same report is opened again', async () => {
      const { win: opened, text } = await editedReport();
      const ask = vi.spyOn(window, 'confirm');

      document
        .getElementById('report-issue')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(ask).not.toHaveBeenCalled();
      expect(opened.callCount('reportPreview')).toBe(1);
      expect(text?.value).toBe('R, editado');
    });

    it('opens it directly when nothing was edited', async () => {
      const opened = await openReport();
      win = opened.win;
      await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
      const ask = vi.spyOn(window, 'confirm');

      await win.push('onConfigGoto', 'report:s2');

      expect(ask).not.toHaveBeenCalled();
      expect(win.argsFor('reportPreview').at(-1)).toEqual(['s2']);
    });
  });

  it('says how many recent errors and warnings the report carries', async () => {
    const opened = await openReport();
    win = opened.win;
    expect(win.callCount('reportPreview')).toBe(1);
    await win.settle('reportPreview', {
      ok: true,
      text: 'REPORT BODY',
      errors: 3,
      warnings: 5,
    });
    expect(summary(opened.dlg)).toBe(
      'Se incluirán 3 errores y 5 avisos recientes',
    );
  });

  it('uses the singular for one of each', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportPreview', {
      ok: true,
      text: '',
      errors: 1,
      warnings: 1,
    });
    expect(summary(opened.dlg)).toBe(
      'Se incluirán 1 error y 1 aviso recientes',
    );
  });

  it('says so when there is nothing to include', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportPreview', {
      ok: true,
      text: '',
      errors: 0,
      warnings: 0,
    });
    expect(summary(opened.dlg)).toBe('No hay errores ni avisos recientes');
  });

  it('opens on the issue as GitHub will show it', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'FULL',
      ghBody:
        '### ¿Qué ha pasado?\n\n(describe el problema)\n\n### Entorno\n\n- DevBar: 0.19.0\n\n```text\n<b>log</b>\n```',
      title: 'Reporte de fallo — DevBar 0.19.0',
      errors: 0,
      warnings: 0,
    });
    expect(
      opened.dlg.querySelector<HTMLElement>('[data-panel="preview"]')?.hidden,
    ).toBe(false);
    expect(opened.dlg.querySelector('[data-issue-title]')?.textContent).toBe(
      'Reporte de fallo — DevBar 0.19.0',
    );
    const issue = opened.dlg.querySelector('[data-issue-body]');
    expect(issue?.querySelector('h4')?.textContent).toBe('¿Qué ha pasado?');
    expect(issue?.querySelector('.md-placeholder')?.textContent).toBe(
      '(describe el problema)',
    );
    // What the text holds is shown, never run as markup.
    expect(issue?.querySelector('pre')?.textContent).toBe('<b>log</b>');
    expect(issue?.querySelector('b')).toBeNull();
    expect(
      opened.dlg.querySelector('[data-issue-where]')?.textContent,
    ).toContain('con tu cuenta de gh');
  });

  it('stays usable when the preview cannot be built', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportPreview', { ok: false, error: 'disk gone' });
    expect(summary(opened.dlg)).toBe('');
    expect(opened.dlg.querySelector('[data-issue-title]')?.textContent).toBe(
      'Sin título',
    );
    click(opened.dlg, '[data-copy]');
    await win.settle('copyReport', { ok: true });
    // Nothing of this open to copy: main's own report goes instead.
    expect(win.argsFor('copyReport')).toEqual([[undefined]]);
  });

  it('holds the GitHub button until it knows whether gh will be used', async () => {
    const opened = await openReport();
    win = opened.win;
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.disabled).toBe(true);
    expect(statusOf(opened.dlg)).toBe('Comprobando gh…'); // why it waits
    await win.settle('reportGhAvailable', true);
    expect(statusOf(opened.dlg)).toBe('');
    expect(github?.textContent).toContain('Publicar en GitHub');
    // …and until this open's text is in.
    expect(github?.disabled).toBe(true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    expect(github?.disabled).toBe(false);
  });

  it("never sends a previous open's text", async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', { ok: true, text: 'OLD', ghBody: 'OLD' });
    opened.dlg.close();
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await win.settleNewest('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.disabled).toBe(true);
    github?.click();
    expect(win.callCount('reportIssue')).toBe(0);
    await win.settleNewest('reportPreview', {
      ok: true,
      text: 'NEW',
      ghBody: 'NEW',
      title: 'T',
    });
    github?.click();
    expect(win.argsFor('reportIssue')).toEqual([
      [{ viaGh: true, body: 'NEW', title: 'T' }],
    ]);
  });

  it('opens the form with the text shown when gh cannot create the issue', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', false);
    await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.textContent).toContain('Abrir en GitHub');
    expect(
      opened.dlg.querySelector('[data-issue-where]')?.textContent,
    ).toContain('se abrirá el formulario de GitHub');
    github?.click();
    expect(win.argsFor('reportIssue')).toEqual([
      [{ viaGh: false, body: 'R', title: 'T' }],
    ]);
  });

  it("says before the click that gh publishes with the user's account", async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.textContent).toContain('Publicar en GitHub');
    await publishWithGh(win, opened.dlg);
    expect(
      opened.dlg.querySelector('[data-issue-where]')?.textContent,
    ).toContain('lo publicarás tú, con tu cuenta de gh');
    expect(win.argsFor('reportIssue')).toEqual([
      [{ viaGh: true, body: 'REPORT', title: 'T' }],
    ]);
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      createdWithGh: true,
    });
    expect(statusOf(opened.dlg)).toContain('Issue creado en GitHub');
    expect(statusOf(opened.dlg)).toContain('el texto está en el portapapeles');
  });

  it('publishes the text as edited, and nothing before the click', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'FULL REPORT',
      errors: 0,
      warnings: 0,
      ghBody: 'FITTED REPORT',
      title: 'T',
    });
    // The redaction catches known shapes, not everything: the user checks.
    expect(opened.dlg.textContent?.replace(/\s+/g, ' ')).toContain(
      'se quitan al prepararlo y otra vez al publicar',
    );
    click(opened.dlg, '[data-tab="edit"]');
    expect(body(opened.dlg)?.value).toBe('FITTED REPORT');
    const edited = body(opened.dlg);
    if (edited) edited.value = 'FITTED REPORT, sin la línea privada';
    click(opened.dlg, '[data-tab="preview"]');
    expect(
      opened.dlg.querySelector('[data-issue-body]')?.textContent,
    ).toContain('sin la línea privada');
    expect(win.callCount('reportIssue')).toBe(0);
    click(opened.dlg, '[data-github]');
    expect(win.argsFor('reportIssue')).toEqual([
      [
        {
          viaGh: true,
          body: 'FITTED REPORT, sin la línea privada',
          title: 'T',
        },
      ],
    ]);
  });

  it('publishes nothing empty', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const text = body(opened.dlg);
    if (text) text.value = '   ';
    opened.dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
    click(opened.dlg, '[data-github]');
    expect(win.callCount('reportIssue')).toBe(0);
    // The field at fault takes the focus.
    expect(document.activeElement).toBe(text);
    expect(statusOf(opened.dlg)).toContain('El texto está vacío');
  });

  it('copies nothing empty, and opens the editor on it, whatever the title', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
    const text = body(opened.dlg);
    if (text) text.value = '   ';
    opened.dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
    click(opened.dlg, '[data-copy]');
    expect(win.callCount('copyReport')).toBe(0);
    expect(document.activeElement).toBe(text);
    expect(statusOf(opened.dlg)).toContain('El texto está vacío');
    // The title is not copied: an empty one does not stop it.
    const title = opened.dlg.querySelector<HTMLInputElement>('[data-gh-title]');
    if (title) title.value = '';
    if (text) text.value = 'R, editado';
    click(opened.dlg, '[data-copy]');
    expect(win.argsFor('copyReport')).toEqual([[undefined, 'R, editado']]);
  });

  it('holds the text to what GitHub accepts, and says why', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const text = body(opened.dlg);
    expect(text?.maxLength).toBe(65_024);
    if (text) text.value = 'x'.repeat(70_000); // pasted past the limit
    click(opened.dlg, '[data-github]');
    expect(win.callCount('reportIssue')).toBe(0);
    expect(statusOf(opened.dlg)).toContain(
      'El texto supera el límite de GitHub',
    );
    // Main judges it the same way, and the dialog says the same.
    if (text) text.value = 'fits';
    click(opened.dlg, '[data-github]');
    await win.settle('reportIssue', {
      ok: false,
      error: 'El texto supera el límite de GitHub',
    });
    expect(statusOf(opened.dlg)).toContain(
      'El texto supera el límite de GitHub',
    );
  });

  it('says the report is on its way and hands the focus to «Volver»', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await publishWithGh(win, opened.dlg);
    const back = opened.dlg.querySelector<HTMLButtonElement>('[data-back]');
    expect(
      opened.dlg.querySelector('[data-status]')?.textContent ?? '',
    ).toContain('Enviando el informe a GitHub…');
    expect(back?.disabled).toBe(false);
    expect(document.activeElement).toBe(back);
  });

  it('keeps the dialog open on a click outside once the text was edited', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const text = body(opened.dlg);
    if (text) text.value = 'R, editado';
    opened.dlg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    opened.dlg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(opened.dlg.open).toBe(true);
  });

  it('keeps edited text on Escape, and closes as usual without edits', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const untouched = new Event('cancel', { cancelable: true });
    opened.dlg.dispatchEvent(untouched);
    expect(untouched.defaultPrevented).toBe(false);
    const text = body(opened.dlg);
    if (text) text.value = 'R, editado';
    const escape = new Event('cancel', { cancelable: true });
    opened.dlg.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(opened.dlg.open).toBe(true);
  });

  it('keeps the edits across the tabs, and hands the focus to «Volver» once sent', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    click(opened.dlg, '[data-tab="edit"]');
    const text = body(opened.dlg);
    if (text) text.value = 'R, editado';
    click(opened.dlg, '[data-tab="preview"]');
    click(opened.dlg, '[data-tab="edit"]');
    expect(text?.value).toBe('R, editado');
    click(opened.dlg, '[data-github]');
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      createdWithGh: true,
    });
    // Locked once the issue exists: the focus lands on «Volver».
    expect(document.activeElement).toBe(
      opened.dlg.querySelector('[data-back]'),
    );
  });

  it('names the created issue and never publishes it twice', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    await win.settle('reportIssue', {
      ok: false,
      copied: true,
      createdWithGh: true,
      url: 'https://github.com/juanjoGonDev/devbar/issues/7',
      error: 'no browser',
    });
    const status = opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    expect(status).toContain('Issue creado en GitHub con gh');
    expect(status).toContain('https://github.com/juanjoGonDev/devbar/issues/7');
    expect(github?.disabled).toBe(true);
    github?.click();
    expect(win.callCount('reportIssue')).toBe(1);
  });

  it('keeps a gh publication in flight locked across a close and reopen', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    opened.dlg.close();
    // Reopened while gh is still creating the issue: no second publication.
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(github?.disabled).toBe(true);
    github?.click();
    expect(win.callCount('reportIssue')).toBe(1);
    await win.settle('reportIssue', {
      ok: false,
      ghFailed: true,
      bodyIncluded: true,
      error: 'HTTP 502',
    });
    // Finished without an issue: the next report may be sent, once this
    // open knows its path and text.
    await win.settleNewest('reportGhAvailable', true);
    await win.settleNewest('reportPreview', { ok: true, text: 'R' });
    expect(github?.disabled).toBe(false);
    opened.dlg.close();
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await win.settleNewest('reportGhAvailable', true);
    await win.settleNewest('reportPreview', { ok: true, text: 'R' });
    expect(github?.disabled).toBe(false);
  });

  it('tells a reopened dialog the issue was created, and keeps gh locked', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    opened.dlg.close();
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(github?.disabled).toBe(true);
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      createdWithGh: true,
    });
    // The issue exists whichever dialog asked: say so where the user looks,
    // and send no second one.
    expect(github?.disabled).toBe(true);
    expect(
      opened.dlg.querySelector('[data-status]')?.textContent ?? '',
    ).toContain('Issue creado');
  });

  it('says it again on a reopen, until a new report starts', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    const status = (): string =>
      opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    const reopen = async (report: string): Promise<void> => {
      opened.dlg.close();
      document
        .getElementById('report-issue')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await win?.settleNewest('reportGhAvailable', true);
      await win?.settleNewest('reportPreview', { ok: true, text: report });
    };
    await publishWithGh(win, opened.dlg); // the report was 'REPORT'
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      createdWithGh: true,
    });
    await reopen('REPORT');
    expect(status()).toContain('Issue creado');
    expect(github?.disabled).toBe(true);
    // Copying the same report starts nothing new: gh stays locked.
    opened.dlg.querySelector<HTMLButtonElement>('[data-copy]')?.click();
    await win.settle('copyReport', { ok: true });
    expect(github?.disabled).toBe(true);
    // A reopen with a different report is a new one.
    await reopen('REPORT, with a new error');
    expect(github?.disabled).toBe(false);
    expect(status()).not.toContain('Issue creado');
  });

  it('keeps gh locked for the session once it could not tell, whatever the report says next', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    await win.settle('reportIssue', { ok: true, ghUncertain: true });
    opened.dlg.close();
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await win.settleNewest('reportGhAvailable', true);
    // gh's own warning landed in app.log: the report changed.
    await win.settleNewest('reportPreview', {
      ok: true,
      text: 'REPORT\n[report] gh no pudo crear el issue',
    });
    expect(github?.disabled).toBe(true);
    expect(
      opened.dlg.querySelector('[data-status]')?.textContent ?? '',
    ).toContain('Puede que el issue se haya creado');
  });

  it('keeps only the report gh could not tell about locked', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    await win.settle('reportIssue', { ok: true, ghUncertain: true });
    opened.dlg.close();
    // An unrelated report, from a notice: gh may publish it.
    await win.push('onConfigGoto', 'report:s1');
    await win.settleNewest('reportGhAvailable', true);
    await win.settleNewest('reportPreview', { ok: true, text: 'OTHER' });
    expect(github?.disabled).toBe(false);
    expect(statusOf(opened.dlg)).toBe('');
    // The plain report again, its preview changed: still locked, and why.
    opened.dlg.close();
    document
      .getElementById('report-issue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await win.settleNewest('reportGhAvailable', true);
    await win.settleNewest('reportPreview', { ok: true, text: 'REPORT, more' });
    expect(github?.disabled).toBe(true);
    expect(statusOf(opened.dlg)).toContain('Puede que el issue se haya creado');
  });

  describe('a report gh created, opened again after another', () => {
    /** Reopens the plain report and answers this open's two questions. */
    async function reopenPlain(
      opened: RendererWindow,
      dlg: HTMLDialogElement,
      text: string,
    ): Promise<void> {
      dlg.close();
      document
        .getElementById('report-issue')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await opened.settleNewest('reportGhAvailable', true);
      await opened.settleNewest('reportPreview', { ok: true, text });
    }

    it("keeps a notice's report locked and says so, whatever its text says next", async () => {
      const opened = await openReport();
      win = opened.win;
      const github =
        opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
      opened.dlg.close();
      await win.push('onConfigGoto', 'report:s1');
      await win.settleNewest('reportGhAvailable', true);
      await win.settleNewest('reportPreview', {
        ok: true,
        text: 'S1',
        title: 'T',
      });
      github?.click();
      await win.settle('reportIssue', { ok: true, createdWithGh: true });
      // Another report: gh may publish it.
      await reopenPlain(win, opened.dlg, 'OTHER');
      expect(github?.disabled).toBe(false);
      expect(statusOf(opened.dlg)).toBe('');
      // The notice's report again, its log grown meanwhile: locked, and why.
      opened.dlg.close();
      await win.push('onConfigGoto', 'report:s1');
      expect(github?.disabled).toBe(true);
      expect(statusOf(opened.dlg)).toContain('Issue creado');
      await win.settleNewest('reportGhAvailable', true);
      await win.settleNewest('reportPreview', {
        ok: true,
        text: 'S1, more',
        title: 'T',
      });
      expect(github?.disabled).toBe(true);
      expect(statusOf(opened.dlg)).toContain('Issue creado');
      github?.click();
      expect(win.callCount('reportIssue')).toBe(1);
    });

    it('keeps the plain report locked while its text is the one gh published', async () => {
      const opened = await openReport();
      win = opened.win;
      await win.settle('reportGhAvailable', true);
      const github =
        opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
      await publishWithGh(win, opened.dlg); // the report was 'REPORT'
      await win.settle('reportIssue', { ok: true, createdWithGh: true });
      opened.dlg.close();
      await win.push('onConfigGoto', 'report:s1');
      await win.settleNewest('reportGhAvailable', true);
      await win.settleNewest('reportPreview', { ok: true, text: 'OTHER' });
      expect(github?.disabled).toBe(false);
      await reopenPlain(win, opened.dlg, 'REPORT');
      expect(github?.disabled).toBe(true);
      expect(statusOf(opened.dlg)).toContain('Issue creado');
      // A plain report with other text is a new one.
      await reopenPlain(win, opened.dlg, 'REPORT, with a new error');
      expect(github?.disabled).toBe(false);
      expect(statusOf(opened.dlg)).toBe('');
    });
  });

  it('says the issue may exist when gh could not tell, and sends no second one', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    await publishWithGh(win, opened.dlg);
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      ghUncertain: true,
    });
    expect(
      opened.dlg.querySelector('[data-status]')?.textContent ?? '',
    ).toContain('Puede que el issue se haya creado');
    expect(github?.disabled).toBe(true);
  });

  it('says gh failed when the browser flow took over', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await publishWithGh(win, opened.dlg);
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      ghFailed: true,
    });
    const status = opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    expect(status).toContain('gh no pudo crear el issue');
    expect(status).toContain('Formulario preparado');
    expect(status).toContain('el texto está en el portapapeles');
  });

  it('ignores a rejected preview', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.fail('reportPreview', new Error('ipc gone'));
    expect(summary(opened.dlg)).toBe('');
  });
});
