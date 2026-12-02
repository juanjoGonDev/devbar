// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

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

/** gh's way: the report shown for review, then «Publicar en GitHub». */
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
  dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
}

const summary = (dlg: HTMLDialogElement): string =>
  dlg.querySelector('[data-summary]')?.textContent ?? '';

describe('renderer/report-modal.ts', () => {
  let win: RendererWindow | null = null;

  afterEach(() => {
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
      opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
      const title =
        opened.dlg.querySelector<HTMLInputElement>('[data-gh-title]');
      expect(title?.value).toBe('Propuesto');
      // The title comes first: it is what GitHub lists the issue by.
      expect(document.activeElement).toBe(title);
      if (title) title.value = 'Corregido';
      opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
      expect(win.argsFor('reportIssue')).toEqual([
        [{ viaGh: true, body: 'R', title: 'Corregido', subject: 's1' }],
      ]);
    });

    it('publishes nothing without a title', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportGhAvailable', true);
      await win.settle('reportPreview', { ok: true, text: 'R', ghBody: 'R' });
      opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
      // Elsewhere, so the check below proves the refusal moved the focus.
      opened.dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]')?.focus();
      opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
      expect(win.callCount('reportIssue')).toBe(0);
      expect(
        opened.dlg.querySelector('[data-status]')?.textContent ?? '',
      ).toContain('El título está vacío');
      expect(document.activeElement).toBe(
        opened.dlg.querySelector('[data-gh-title]'),
      );
    });

    it('copies it, and opens GitHub on it without gh', async () => {
      const opened = await openFromNotice();
      win = opened.win;
      await win.settle('reportGhAvailable', false);
      await win.settle('reportPreview', { ok: true, text: 'R', title: 'T' });
      opened.dlg.querySelector<HTMLButtonElement>('[data-copy]')?.click();
      await win.settle('copyReport', { ok: true });
      opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
      expect(win.argsFor('copyReport')).toEqual([['s1']]);
      expect(win.argsFor('reportIssue')).toEqual([
        [{ viaGh: false, subject: 's1' }],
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

  it('lets the user read the report before sending it', async () => {
    const opened = await openReport();
    win = opened.win;
    const preview = opened.dlg.querySelector('details[data-preview]');
    expect(preview?.querySelector('summary')?.textContent).toContain(
      'Ver el informe',
    );
    await win.settle('reportPreview', {
      ok: true,
      text: '### Entorno\n- DevBar: 0.10.0',
      errors: 0,
      warnings: 0,
    });
    expect(preview?.querySelector('pre')?.textContent).toBe(
      '### Entorno\n- DevBar: 0.10.0',
    );
  });

  it('stays usable when the preview cannot be built', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportPreview', { ok: false, error: 'disk gone' });
    expect(summary(opened.dlg)).toBe('');
    expect(
      opened.dlg.querySelector<HTMLElement>('details[data-preview]')?.hidden,
    ).toBe(true);
    opened.dlg.querySelector<HTMLButtonElement>('[data-copy]')?.click();
    await win.settle('copyReport', { ok: true });
    expect(win.callCount('copyReport')).toBe(1);
  });

  it('holds the GitHub button until it knows whether gh will be used', async () => {
    const opened = await openReport();
    win = opened.win;
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    const status = (): string =>
      opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    expect(github?.disabled).toBe(true);
    expect(status()).toBe('Comprobando gh…'); // why the button waits
    await win.settle('reportGhAvailable', true);
    expect(status()).toBe('');
    expect(github?.textContent).toContain('Crear issue con gh');
    // …and, for gh, until this open's text to review is in.
    expect(github?.disabled).toBe(true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    expect(github?.disabled).toBe(false);
  });

  it("never offers a previous open's text for review", async () => {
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
    const review = opened.dlg.querySelector<HTMLElement>('[data-gh-review]');
    expect(github?.disabled).toBe(true);
    github?.click();
    expect(review?.hidden).toBe(true);
    await win.settleNewest('reportPreview', {
      ok: true,
      text: 'NEW',
      ghBody: 'NEW',
    });
    github?.click();
    expect(
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]')?.value,
    ).toBe('NEW');
  });

  it('keeps the browser flow when gh cannot create the issue', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', false);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.textContent).toContain('Reportar bug en GitHub');
    expect(
      opened.dlg.querySelector<HTMLElement>('[data-gh-note]')?.hidden,
    ).toBe(true);
    github?.click();
    expect(win.argsFor('reportIssue')).toEqual([[{ viaGh: false }]]);
  });

  it('warns before the click that gh publishes the issue directly', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    expect(github?.textContent).toContain('Crear issue con gh');
    const note = opened.dlg.querySelector<HTMLElement>('[data-gh-note]');
    expect(note?.hidden).toBe(false);
    expect(note?.textContent).toContain('tu cuenta');
    expect(note?.textContent).toContain('revisar');
    await publishWithGh(win, opened.dlg);
    expect(win.argsFor('reportIssue')).toEqual([
      [{ viaGh: true, body: 'REPORT', title: 'T' }],
    ]);
    await win.settle('reportIssue', {
      ok: true,
      bodyIncluded: true,
      createdWithGh: true,
    });
    const status = opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    expect(status).toContain('Issue creado en GitHub');
    expect(status).toContain('el texto revisado está en el portapapeles');
  });

  it('shows exactly what gh will publish, editable, and sends nothing until «Publicar»', async () => {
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
    const review = opened.dlg.querySelector<HTMLElement>('[data-gh-review]');
    expect(review?.hidden).toBe(true);
    opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
    expect(review?.hidden).toBe(false);
    // The redaction catches known shapes, not everything: the user checks.
    const note = review?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(note).toContain(
      'Antes de publicar se vuelven a quitar credenciales y rutas personales',
    );
    expect(note).not.toContain('exactamente');
    const body =
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
    expect(body?.value).toBe('FITTED REPORT');
    expect(win.callCount('reportIssue')).toBe(0);
    // «Cancelar»: nothing sent, back to the dialog.
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]')?.click();
    expect(review?.hidden).toBe(true);
    expect(win.callCount('reportIssue')).toBe(0);
    // Edited, then published: that edited text is what gh gets.
    opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
    if (body) body.value = 'FITTED REPORT, sin la línea privada';
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
    expect(win.argsFor('reportIssue')).toEqual([
      [
        {
          viaGh: true,
          body: 'FITTED REPORT, sin la línea privada',
          title: 'T',
        },
      ],
    ]);
    expect(review?.hidden).toBe(true);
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
    opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
    const body =
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
    if (body) body.value = '   ';
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]')?.focus();
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
    expect(win.callCount('reportIssue')).toBe(0);
    // The field at fault takes the focus.
    expect(document.activeElement).toBe(body);
    expect(
      opened.dlg.querySelector('[data-status]')?.textContent ?? '',
    ).toContain('El texto está vacío');
  });

  it('holds the review to what GitHub accepts, and says why', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const body =
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
    expect(body?.maxLength).toBe(65_024);
    opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
    if (body) body.value = 'x'.repeat(70_000); // pasted past the limit
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
    expect(win.callCount('reportIssue')).toBe(0);
    const status = (): string =>
      opened.dlg.querySelector('[data-status]')?.textContent ?? '';
    expect(status()).toContain('El texto supera el límite de GitHub');
    // Main judges it the same way, and the dialog says the same.
    if (body) body.value = 'fits';
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
    await win.settle('reportIssue', {
      ok: false,
      error: 'El texto supera el límite de GitHub',
    });
    expect(status()).toContain('El texto supera el límite de GitHub');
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

  it('keeps the dialog open on a click outside while the review shows', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    opened.dlg.querySelector<HTMLButtonElement>('[data-github]')?.click();
    opened.dlg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    opened.dlg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(opened.dlg.open).toBe(true);
  });

  it('closes only the review on Escape, keeping the edits', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    const body =
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
    const review = opened.dlg.querySelector<HTMLElement>('[data-gh-review]');
    github?.click();
    if (body) body.value = 'R, editado';
    const escape = new Event('cancel', { cancelable: true });
    opened.dlg.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(review?.hidden).toBe(true);
    expect(opened.dlg.open).toBe(true);
    expect(document.activeElement).toBe(github);
    github?.click();
    expect(body?.value).toBe('R, editado');
    // With no review open, Escape closes the dialog as usual.
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]')?.click();
    const again = new Event('cancel', { cancelable: true });
    opened.dlg.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(false);
  });

  it('keeps the edits across «Cancelar» and hands the focus back', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.settle('reportGhAvailable', true);
    await win.settle('reportPreview', {
      ok: true,
      text: 'R',
      ghBody: 'R',
      title: 'T',
    });
    const github = opened.dlg.querySelector<HTMLButtonElement>('[data-github]');
    const body =
      opened.dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
    github?.click();
    if (body) body.value = 'R, editado';
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]')?.click();
    expect(document.activeElement).toBe(github);
    github?.click();
    expect(body?.value).toBe('R, editado');
    opened.dlg.querySelector<HTMLButtonElement>('[data-gh-publish]')?.click();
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
    expect(status).toContain('el texto revisado está en el portapapeles');
  });

  it('ignores a rejected preview', async () => {
    const opened = await openReport();
    win = opened.win;
    await win.fail('reportPreview', new Error('ipc gone'));
    expect(summary(opened.dlg)).toBe('');
  });
});
