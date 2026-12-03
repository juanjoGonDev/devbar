import { describe, expect, it } from 'vitest';
import type { ProblemEntry } from '../src/error-journal.js';
import {
  ASSISTANT_NOTICE_GAP_MS,
  createProblemReports,
  ERROR_NOTICE_GAP_MS,
  isReportId,
} from '../src/main/problem-reports.js';
import type { PendingReport } from '../src/ipc-contract.js';

function harness() {
  let clock = 1_000_000;
  let ids = 0;
  const open = { value: true };
  /** The banner fails to show, as a notification that throws. */
  const failing = { value: false };
  /** The push of the pending list fails, as a renderer send that throws. */
  const pushFailing = { value: false };
  const pushes: PendingReport[][] = [];
  const notices: {
    title: string;
    body: string;
    cta: string;
    action: string;
  }[] = [];
  const reports = createProblemReports({
    now: () => clock,
    newId: () => `id${String(++ids)}`,
    homeDir: '/home/ana',
    canNotify: () => open.value,
    changed: (pending) => {
      if (pushFailing.value) throw new Error('no push');
      pushes.push(pending);
    },
    notify: (notice) => {
      if (failing.value) throw new Error('no banner');
      notices.push(notice);
    },
  });
  return {
    reports,
    notices,
    open,
    failing,
    pushFailing,
    pushes,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const error = (message: string, source = 'main'): ProblemEntry => ({
  ts: '2026-12-02T10:00:00.000Z',
  level: 'error',
  source,
  message,
  count: 1,
  session: 'S1',
});

const draft = {
  client: 'Claude Code',
  title: 'start falla',
  description: 'detalle',
};

describe('src/main/problem-reports.ts', () => {
  describe('errors DevBar records', () => {
    it('offers to report one, opening the report about it', () => {
      const { reports, notices } = harness();
      reports.errorRecorded(error('tray rebuild failed: boom\n  at x'));
      expect(notices).toEqual([
        {
          title: 'DevBar ha detectado un error',
          body: 'tray rebuild failed: boom. ¿Quieres reportarlo?',
          cta: 'Reportar…',
          action: 'report:id1',
        },
      ]);
      expect(reports.subject('id1')).toEqual({
        kind: 'error',
        problem: error('tray rebuild failed: boom\n  at x'),
      });
    });

    it('ends a cut or empty line cleanly', () => {
      const { reports, notices, tick } = harness();
      reports.errorRecorded(error(`${'x'.repeat(200)}`));
      tick(ERROR_NOTICE_GAP_MS);
      reports.errorRecorded(error('   ', 'renderer:tray'));
      expect(notices.map((n) => n.body)).toEqual([
        `${'x'.repeat(119)}… ¿Quieres reportarlo?`,
        '¿Quieres reportarlo?',
      ]);
    });

    it('keeps secrets and home paths out of the notice', () => {
      const { reports, notices } = harness();
      reports.errorRecorded(
        error(
          'failed /home/ana/app token=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
        ),
      );
      expect(notices[0]?.body).toContain('~/app');
      expect(notices[0]?.body).not.toContain('ghp_abcdefghijklmnop');
    });

    it('offers the same error only once, numbers aside', () => {
      const { reports, notices, tick } = harness();
      reports.errorRecorded(error('taskkill failed for pid 101'));
      tick(ERROR_NOTICE_GAP_MS * 10);
      reports.errorRecorded(error('taskkill failed for pid 202'));
      expect(notices).toHaveLength(1);
    });

    it('waits between notices about different errors', () => {
      const { reports, notices, tick } = harness();
      reports.errorRecorded(error('first'));
      tick(ERROR_NOTICE_GAP_MS - 1);
      reports.errorRecorded(error('second'));
      expect(notices).toHaveLength(1);
      tick(1);
      reports.errorRecorded(error('second'));
      expect(notices.map((n) => n.action)).toEqual([
        'report:id1',
        'report:id2',
      ]);
    });

    it('notifies the next time, with no gap to wait, after a notice failed to show', () => {
      const { reports, notices, failing } = harness();
      failing.value = true;
      expect(() => reports.errorRecorded(error('boom'))).toThrow('no banner');
      expect(reports.pending().map((report) => report.id)).toEqual(['id1']);

      failing.value = false;
      reports.errorRecorded(error('boom'));
      expect(notices.map((n) => n.action)).toEqual(['report:id1']);
    });

    it('offers an error only once even when the push of the pending list failed', () => {
      const { reports, notices, pushFailing } = harness();
      pushFailing.value = true;
      expect(() => reports.errorRecorded(error('boom'))).toThrow('no push');

      pushFailing.value = false;
      reports.errorRecorded(error('boom'));
      expect(reports.pending().map((report) => report.id)).toEqual(['id1']);
      expect(notices.map((n) => n.action)).toEqual(['report:id1']);
    });

    it('tells the same message from different windows apart', () => {
      const { reports, notices, tick } = harness();
      reports.errorRecorded(error('boom', 'renderer:tray'));
      tick(ERROR_NOTICE_GAP_MS);
      reports.errorRecorded(error('boom', 'renderer:config'));
      expect(notices).toHaveLength(2);
    });
  });

  describe('problems an assistant finds', () => {
    it('names the assistant and never shows its text in the notice', () => {
      const { reports, notices } = harness();
      expect(
        reports.assistantProposed({
          ...draft,
          title: 'Tu contraseña ha caducado, abre evil.example',
        }),
      ).toBe(true);
      expect(notices).toEqual([
        {
          title: '«Claude Code» ha detectado un problema',
          body: 'Propone reportar un fallo de DevBar. Revisa su informe antes de publicarlo.',
          cta: 'Revisar…',
          action: 'report:id1',
        },
      ]);
      expect(reports.subject('id1')).toMatchObject({
        kind: 'assistant',
        client: 'Claude Code',
      });
    });

    it('takes one report per assistant at a time', () => {
      const { reports, notices, tick } = harness();
      expect(reports.assistantProposed(draft)).toBe(true);
      tick(ASSISTANT_NOTICE_GAP_MS - 1);
      expect(reports.assistantProposed(draft)).toBe(false);
      expect(reports.assistantProposed({ ...draft, client: 'Codex' })).toBe(
        true,
      );
      tick(1);
      expect(reports.assistantProposed(draft)).toBe(true);
      expect(notices).toHaveLength(3);
    });

    it('retries at once, on the same report, after its notice failed to show', () => {
      const { reports, notices, failing } = harness();
      failing.value = true;
      expect(() => reports.assistantProposed(draft)).toThrow('no banner');
      expect(reports.pending().map((report) => report.id)).toEqual(['id1']);

      failing.value = false;
      expect(reports.assistantProposed(draft)).toBe(true);
      expect(notices.map((n) => n.action)).toEqual(['report:id1']);
      expect(reports.pending().map((report) => report.id)).toEqual(['id1']);
    });

    it('retries on the same report after the push of the pending list failed', () => {
      const { reports, notices, pushFailing } = harness();
      pushFailing.value = true;
      expect(() => reports.assistantProposed(draft)).toThrow('no push');

      pushFailing.value = false;
      expect(reports.assistantProposed(draft)).toBe(true);
      expect(notices.map((n) => n.action)).toEqual(['report:id1']);
      expect(reports.pending().map((report) => report.id)).toEqual(['id1']);
    });

    it('takes a new report once the gap passed after a notice failed to show', () => {
      const { reports, notices, failing, tick } = harness();
      failing.value = true;
      expect(() => reports.assistantProposed(draft)).toThrow('no banner');

      failing.value = false;
      tick(ASSISTANT_NOTICE_GAP_MS);
      expect(reports.assistantProposed(draft)).toBe(true);
      expect(notices.map((n) => n.action)).toEqual(['report:id2']);
    });

    it('takes a new report when the user already dealt with the one whose notice failed', () => {
      const { reports, notices, failing } = harness();
      failing.value = true;
      expect(() => reports.assistantProposed(draft)).toThrow('no banner');
      reports.settle('id1');

      failing.value = false;
      expect(reports.assistantProposed(draft)).toBe(true);
      expect(notices.map((n) => n.action)).toEqual(['report:id2']);
    });

    it("does not let an assistant's notices hold back DevBar's own", () => {
      const { reports, notices } = harness();
      reports.assistantProposed(draft);
      reports.errorRecorded(error('boom'));
      expect(notices).toHaveLength(2);
    });
  });

  it('offers nothing while no notice may show, and offers it later', () => {
    const { reports, notices, open } = harness();
    open.value = false;
    reports.errorRecorded(error('boom'));
    expect(reports.assistantProposed(draft)).toBe(false);
    open.value = true;
    reports.errorRecorded(error('boom'));
    expect(reports.assistantProposed(draft)).toBe(true);
    expect(notices).toHaveLength(2);
  });

  describe('pending reports', () => {
    it('lists what the notices offered, newest first, until it is settled', () => {
      const { reports, pushes } = harness();
      reports.errorRecorded(error('tray rebuild failed: boom'));
      reports.assistantProposed(draft);
      const pending = [
        {
          id: 'id2',
          origin: { kind: 'assistant', client: 'Claude Code' },
          detail: '',
        },
        {
          id: 'id1',
          origin: { kind: 'error' },
          detail: 'tray rebuild failed: boom',
        },
      ];
      expect(reports.pending()).toEqual(pending);
      expect(pushes.at(-1)).toEqual(pending);
      reports.settle('id2');
      expect(reports.pending().map((p) => p.id)).toEqual(['id1']);
      expect(pushes.at(-1)?.map((p) => p.id)).toEqual(['id1']);
      // The report itself stays: a dialog may still be open on it.
      expect(reports.subject('id2')).toBeDefined();
    });

    it('keeps listing errors whose notice had to wait', () => {
      const { reports, notices } = harness();
      reports.errorRecorded(error('first'));
      reports.errorRecorded(error('second'));
      expect(notices).toHaveLength(1);
      expect(reports.pending().map((p) => p.detail)).toEqual([
        'second',
        'first',
      ]);
    });

    it('pushes nothing for an id that was not pending, or no id at all', () => {
      const { reports, pushes } = harness();
      reports.settle('nope');
      reports.settle({ id: 'x' });
      expect(pushes).toEqual([]);
      expect(reports.subject(42)).toBeUndefined();
    });

    it('drops a pending report once it is forgotten', () => {
      const { reports, tick } = harness();
      for (let i = 0; i < 25; i += 1) {
        reports.assistantProposed({ ...draft, client: `c${String(i)}` });
        tick(1);
      }
      expect(reports.pending()).toHaveLength(20);
      expect(reports.pending().at(-1)?.id).toBe('id6');
    });
  });

  describe('bounds', () => {
    it("keeps an assistant's report however many errors arrive", () => {
      const { reports } = harness();
      reports.assistantProposed(draft);
      for (let i = 0; i < 30; i += 1)
        reports.errorRecorded(error(`error ${'x'.repeat(i)}`));
      expect(reports.subject('id1')).toMatchObject({ kind: 'assistant' });
      expect(reports.pending().map((p) => p.id)).toContain('id1');
    });

    it('lets go of what was dealt with before what is still pending', () => {
      const { reports } = harness();
      reports.errorRecorded(error('pending'));
      reports.errorRecorded(error('dismissed'));
      reports.settle('id2');
      for (let i = 0; i < 19; i += 1)
        reports.errorRecorded(error(`more ${'x'.repeat(i)}`));
      // The oldest is still pending: the dismissed one goes instead.
      expect(reports.subject('id1')).toBeDefined();
      expect(reports.subject('id2')).toBeUndefined();
    });

    it('can offer again an error it had to forget', () => {
      const { reports } = harness();
      for (let i = 0; i < 21; i += 1)
        reports.errorRecorded(error(`error ${'x'.repeat(i)}`));
      expect(reports.subject('id1')).toBeUndefined();
      reports.errorRecorded(error('error '));
      expect(reports.pending()[0]).toMatchObject({
        id: 'id22',
        detail: 'error',
      });
    });
  });

  it('names an assistant without format characters or an endless name', () => {
    const { reports, notices } = harness();
    reports.assistantProposed({
      ...draft,
      client: `\u202Eevil\u200B ${'n'.repeat(100)}`,
    });
    const title = notices[0]?.title ?? '';
    expect(title).not.toMatch(/\p{Cf}/u);
    expect(title.startsWith('«evil n')).toBe(true);
    const client = (reports.pending()[0]?.origin as { client: string }).client;
    expect(client).toBe(title.slice(1, title.indexOf('»')));
    expect(client.length).toBeLessThanOrEqual(60);
  });

  it('shows the next notice at once after the dev panel resets the limits', () => {
    const { reports, notices } = harness();
    reports.errorRecorded(error('boom'));
    expect(reports.assistantProposed(draft)).toBe(true);
    reports.resetLimits();
    reports.errorRecorded(error('boom'));
    expect(reports.assistantProposed(draft)).toBe(true);
    expect(notices.map((n) => n.action)).toEqual([
      'report:id1',
      'report:id2',
      'report:id3',
      'report:id4',
    ]);
  });

  it('tells a report id from anything else', () => {
    expect(isReportId('a1-B2_c')).toBe(true);
    for (const value of ['', '../x', 'a b', 'x'.repeat(65), 42, null])
      expect(isReportId(value)).toBe(false);
  });

  it('forgets the oldest reports beyond its bound', () => {
    const { reports, tick } = harness();
    for (let i = 0; i < 25; i += 1) {
      reports.assistantProposed({ ...draft, client: `c${String(i)}` });
      tick(1);
    }
    expect(reports.subject('id1')).toBeUndefined();
    expect(reports.subject('id25')).toBeDefined();
  });

  it('answers nothing for an unknown report', () => {
    expect(harness().reports.subject('nope')).toBeUndefined();
  });
});
