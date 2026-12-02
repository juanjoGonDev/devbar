import { describe, expect, it } from 'vitest';
import type { ProblemEntry } from '../src/error-journal.js';
import {
  ASSISTANT_NOTICE_GAP_MS,
  createProblemReports,
  ERROR_NOTICE_GAP_MS,
} from '../src/main/problem-reports.js';

function harness() {
  let clock = 1_000_000;
  let ids = 0;
  const open = { value: true };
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
    notify: (notice) => notices.push(notice),
  });
  return {
    reports,
    notices,
    open,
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
