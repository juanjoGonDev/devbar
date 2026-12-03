import { describe, expect, it } from 'vitest';
import { CONFIG, harness } from './helpers/app-ipc-harness.js';

describe('src/main/ipc/app-ipc.ts', () => {
  describe('app:reportIssue', () => {
    it('copies the report, opens the URL and reports whether the body rode along', async () => {
      const h = harness();
      const res = await h.ipc.invoke('app:reportIssue');
      expect(res).toEqual({ ok: true, bodyIncluded: true });
      expect(h.calls).toContain('reportIssue');
      expect(h.calls).toContain(
        'external:https://github.test/issues/new?title=x',
      );
    });

    it('copies the report without opening anything', async () => {
      const h = harness();
      const res = await h.ipc.invoke('app:copyReport');
      expect(res).toEqual({ ok: true });
      expect(h.calls).toContain('copyReport');
      expect(h.calls).not.toContain(
        'external:https://github.test/issues/new?title=x',
      );
    });

    it('previews the report and its problem counts without copying', async () => {
      const h = harness();
      expect(await h.ipc.invoke('app:reportPreview')).toEqual({
        ok: true,
        text: 'REPORT',
        errors: 2,
        warnings: 1,
        ghBody: 'REPORT',
        title: 'T',
      });
      expect(h.calls).not.toContain('copyReport');
    });

    it('answers a failed preview instead of rejecting', async () => {
      const h = harness({
        reportPreview: () => {
          throw new Error('disk gone');
        },
      });
      expect(await h.ipc.invoke('app:reportPreview')).toEqual({
        ok: false,
        error: 'disk gone',
      });
    });

    it('opens nothing when the report could not be copied', async () => {
      const h = harness({
        reportIssue: () => Promise.reject(new Error('clipboard busy')),
      });
      const res = await h.ipc.invoke('app:reportIssue');
      // No `copied: true`: the clipboard holds nothing to paste, and the
      // browser stays closed rather than opening an issue with no report.
      expect(res).toEqual({ ok: false, error: 'clipboard busy' });
      expect(h.calls.some((call) => call.startsWith('external:'))).toBe(false);
    });

    it('creates the issue with gh only when the dialog announced it', async () => {
      const asked: boolean[] = [];
      const h = harness({
        reportIssue: (viaGh) => {
          asked.push(viaGh);
          return Promise.resolve({
            url: 'https://github.test/issues/7',
            bodyIncluded: true,
            createdWithGh: viaGh,
          });
        },
      });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'B',
        }),
      ).toEqual({
        ok: true,
        bodyIncluded: true,
        createdWithGh: true,
      });
      expect(h.calls).toContain('external:https://github.test/issues/7');
      // Anything but an explicit `viaGh: true` is the URL flow.
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', { viaGh: 'yes' });
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue');
      // …and so is gh asked for by any window but the config one, whose
      // dialog is the only one that shows the text for review.
      await h.ipc.invoke('app:reportIssue', { viaGh: true, body: 'B' });
      expect(asked).toEqual([true, false, false, false]);
    });

    it('publishes with gh exactly the body the user reviewed, and nothing else', async () => {
      const bodies: (string | undefined)[] = [];
      const h = harness({
        reportIssue: (_viaGh, body) => {
          bodies.push(body);
          return Promise.resolve({
            url: 'https://github.test/issues/7',
            bodyIncluded: true,
            createdWithGh: true,
          });
        },
      });
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'Edited',
      });
      expect(bodies).toEqual(['Edited']);
      for (const body of [undefined, '', '   ', 42])
        expect(
          await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
            viaGh: true,
            body,
          }),
        ).toEqual({ ok: false, error: 'El texto está vacío' });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'x'.repeat(70_000),
        }),
      ).toEqual({ ok: false, error: 'El texto supera el límite de GitHub' });
      expect(bodies).toEqual(['Edited']);
    });

    it('lists the pending reports and dismisses one', () => {
      const pending = [{ id: 'a1', origin: { kind: 'error' }, detail: 'x' }];
      const h = harness({
        problemReports: {
          subject: () => undefined,
          pending: () => pending as never,
          settle: (id) => h.calls.push(`settle:${id}`),
        },
      });
      expect(h.ipc.invoke('reports:list')).toEqual(pending);
      expect(h.ipc.invoke('reports:dismiss', 'a1')).toEqual({ ok: true });
      expect(h.calls.filter((c) => c.startsWith('settle:'))).toEqual([
        'settle:a1',
      ]);
    });

    it("stops listing a notice's report once it is on its way", async () => {
      const subject = { kind: 'error' as const, problem: {} as never };
      const settled = (h: ReturnType<typeof harness>): string[] =>
        h.calls.filter((c) => c.startsWith('settle:'));
      const known = {
        subject: (id: unknown) => (id === 's1' ? subject : undefined),
        pending: () => [],
      };
      const h = harness({
        problemReports: {
          ...known,
          settle: (id) => h.calls.push(`settle:${id}`),
        },
      });
      await h.ipc.invoke('app:reportIssue', { subject: 's1' });
      await h.ipc.invoke('app:copyReport', 's1');
      // On the clipboard, though the browser never opened: it went out too.
      const noBrowser = harness({
        problemReports: {
          ...known,
          settle: (id) => noBrowser.calls.push(`settle:${id}`),
        },
        openExternalAsync: () => Promise.reject(new Error('no browser')),
      });
      await noBrowser.ipc.invoke('app:reportIssue', { subject: 's1' });
      expect(settled(noBrowser)).toEqual(['settle:s1']);
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'B',
        subject: 's1',
      });
      expect(settled(h)).toEqual(['settle:s1', 'settle:s1', 'settle:s1']);
      // Nothing sent, nothing settled: a refused copy, a failed report.
      const failing = harness({
        problemReports: {
          ...known,
          settle: (id) => failing.calls.push(`settle:${id}`),
        },
        copyReport: () => Promise.resolve({ ok: false, error: 'busy' }),
        reportIssue: () => Promise.reject(new Error('clipboard busy')),
      });
      await failing.ipc.invoke('app:copyReport', 's1');
      await failing.ipc.invoke('app:reportIssue', { subject: 's1' });
      expect(settled(failing)).toEqual([]);
    });

    it('sends the text the dialog shows to the form and the clipboard, from config only', async () => {
      const seen: unknown[] = [];
      const h = harness({
        reportIssue: (viaGh, body, about) => {
          seen.push(['issue', viaGh, body, about]);
          return Promise.resolve({
            url: 'https://github.test/x',
            bodyIncluded: true,
          });
        },
        copyReport: (subject, body) => {
          seen.push(['copy', subject, body]);
          return Promise.resolve({ ok: true });
        },
      });
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        body: 'Editado',
        title: 'Título',
      });
      await h.ipc.invokeFrom(CONFIG, 'app:copyReport', undefined, 'Editado');
      // Another window, or a text GitHub would refuse: main's own report.
      await h.ipc.invoke('app:reportIssue', { body: 'Otro', title: 'T' });
      await h.ipc.invoke('app:copyReport', undefined, 'Otro');
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        body: '  ',
        title: '',
      });
      expect(seen).toEqual([
        ['issue', false, 'Editado', { title: 'Título' }],
        ['copy', undefined, 'Editado'],
        ['issue', false, undefined, {}],
        ['copy', undefined, undefined],
        ['issue', false, undefined, {}],
      ]);
    });

    it("refuses a dialog's text GitHub would not take, instead of copying main's report", async () => {
      const copied: unknown[] = [];
      const h = harness({
        copyReport: (subject, body) => {
          copied.push([subject, body]);
          return Promise.resolve({ ok: true });
        },
      });
      for (const body of ['', '   ', 42])
        expect(
          await h.ipc.invokeFrom(CONFIG, 'app:copyReport', undefined, body),
        ).toEqual({ ok: false, error: 'El texto está vacío' });
      expect(copied).toEqual([]);
      // No text sent: main's own report.
      await h.ipc.invokeFrom(CONFIG, 'app:copyReport');
      expect(copied).toEqual([[undefined, undefined]]);
    });

    it("hands over what a notice's id offers to report, and nothing else", async () => {
      const subject = {
        kind: 'assistant' as const,
        client: 'Codex',
        title: 't',
        description: 'd',
      };
      const seen: unknown[] = [];
      const h = harness({
        problemReports: {
          subject: (id) => (id === 'a1-b2' ? subject : undefined),
          pending: () => [],
          settle: () => undefined,
        },
        reportIssue: (viaGh, body, about) => {
          seen.push(['issue', viaGh, body, about]);
          return Promise.resolve({
            url: 'https://github.test/x',
            bodyIncluded: true,
          });
        },
        copyReport: (subject) => {
          seen.push(['copy', subject]);
          return Promise.resolve({ ok: true });
        },
        reportPreview: (subject) => {
          seen.push(['preview', subject]);
          return { text: '', errors: 0, warnings: 0, ghBody: '', title: 'T' };
        },
      });
      await h.ipc.invoke('app:reportIssue', { subject: 'a1-b2' });
      await h.ipc.invoke('app:copyReport', 'a1-b2');
      await h.ipc.invoke('app:reportPreview', 'a1-b2');
      await h.ipc.invoke('app:reportIssue', { subject: '../x' });
      await h.ipc.invoke('app:copyReport', 42);
      await h.ipc.invoke('app:reportPreview', 'x'.repeat(65));
      await h.ipc.invoke('app:reportPreview', 'gone');
      expect(seen).toEqual([
        ['issue', false, undefined, { subject }],
        ['copy', subject],
        ['preview', subject],
        ['issue', false, undefined, {}],
        ['copy', undefined],
        ['preview', undefined],
        ['preview', undefined],
      ]);
    });

    it('publishes with gh the title the user reviewed, if GitHub takes it', async () => {
      const abouts: unknown[] = [];
      const h = harness({
        reportIssue: (_viaGh, _body, about) => {
          abouts.push(about);
          return Promise.resolve({
            url: 'https://github.test/issues/7',
            bodyIncluded: true,
            createdWithGh: true,
          });
        },
      });
      await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'B',
        title: 'Mi título',
        subject: 's1',
      });
      expect(abouts).toEqual([{ title: 'Mi título' }]);
      for (const [title, error] of [
        ['  ', 'El título está vacío'],
        [42, 'El título está vacío'],
        ['x'.repeat(257), 'El título supera el límite de GitHub'],
      ] as const)
        expect(
          await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
            viaGh: true,
            body: 'B',
            title,
          }),
        ).toEqual({ ok: false, error });
      expect(abouts).toHaveLength(1);
    });

    it('still says gh created the issue when its page fails to open', async () => {
      const h = harness({
        reportIssue: () =>
          Promise.resolve({
            url: 'https://github.test/issues/7',
            bodyIncluded: true,
            createdWithGh: true,
          }),
        openExternalAsync: () => Promise.reject(new Error('no browser')),
      });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'B',
        }),
      ).toEqual({
        ok: false,
        copied: true,
        createdWithGh: true,
        url: 'https://github.test/issues/7',
        error: 'no browser',
      });
    });

    it('opens no browser for a gh run DevBar ended by quitting', async () => {
      const opened: string[] = [];
      const h = harness({
        reportIssue: () =>
          Promise.resolve({
            url: 'https://github.test/issues',
            bodyIncluded: true,
            ghUncertain: true,
            quitting: true,
          }),
        openExternalAsync: (url: string) => {
          opened.push(url);
          return Promise.resolve();
        },
      });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'B',
        }),
      ).toEqual({ ok: true, bodyIncluded: true, ghUncertain: true });
      expect(opened).toEqual([]);
    });

    it('runs one gh publication for concurrent requests', async () => {
      let finish = (): void => undefined;
      let runs = 0;
      const h = harness({
        reportIssue: () => {
          runs += 1;
          return new Promise((resolve) => {
            finish = () =>
              resolve({
                url: 'https://github.test/issues/7',
                bodyIncluded: true,
                createdWithGh: true,
              });
          });
        },
      });
      const first = h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'B',
      });
      const second = h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'B',
      });
      finish();
      const expected = { ok: true, bodyIncluded: true, createdWithGh: true };
      await expect(first).resolves.toEqual(expected);
      await expect(second).resolves.toEqual(expected);
      expect(runs).toBe(1);
      expect(
        h.calls.filter((c) => c === 'external:https://github.test/issues/7'),
      ).toHaveLength(1);
      // Once settled, a new report runs again.
      void h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
        viaGh: true,
        body: 'B',
      });
      expect(runs).toBe(2);
    });

    it('says when gh may have created the issue, opening the issue list', async () => {
      const h = harness({
        reportIssue: () =>
          Promise.resolve({
            url: 'https://github.test/issues',
            bodyIncluded: true,
            ghUncertain: true,
          }),
      });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'B',
        }),
      ).toEqual({
        ok: true,
        bodyIncluded: true,
        ghUncertain: true,
      });
      expect(h.calls).toContain('external:https://github.test/issues');
    });

    it('says when gh failed and the URL flow took over', async () => {
      const h = harness({
        reportIssue: () =>
          Promise.resolve({
            url: 'https://github.test/issues/new?title=x',
            bodyIncluded: true,
            ghFailed: true,
          }),
      });
      expect(
        await h.ipc.invokeFrom(CONFIG, 'app:reportIssue', {
          viaGh: true,
          body: 'B',
        }),
      ).toEqual({
        ok: true,
        bodyIncluded: true,
        ghFailed: true,
      });
    });

    it('answers whether gh can create the issue', async () => {
      expect(await harness().ipc.invoke('app:reportGhAvailable')).toBe(true);
      const broken = harness({
        reportGhAvailable: () => Promise.reject(new Error('boom')),
      });
      expect(await broken.ipc.invoke('app:reportGhAvailable')).toBe(false);
    });

    it('reports failure when the browser refuses to open', async () => {
      const h = harness({
        openExternalAsync: () => Promise.reject(new Error('no browser')),
      });
      const res = await h.ipc.invoke('app:reportIssue');
      // The launch is awaited: a rejected open can no longer masquerade
      // as success — and the report IS on the clipboard already, which
      // the renderer must be able to tell the user.
      expect(res).toEqual({ ok: false, copied: true, error: 'no browser' });
    });
  });
});
