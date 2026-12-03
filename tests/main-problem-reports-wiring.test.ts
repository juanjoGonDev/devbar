import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isReady: () => true } }));

const { onErrorRecorded } = await import('../src/logger.js');
const { noticesFor } = await import('../src/main/problem-reports-wiring.js');
const { createWindowRegistry } = await import('../src/main/renderer-bus.js');

function wired(phase: () => string) {
  const banners: string[] = [];
  const reports = noticesFor(
    { showBannerNotification: (title) => banners.push(title) },
    createWindowRegistry(() => null),
    phase,
  );
  return { reports, banners };
}

const draft = { client: 'Codex', title: 't', description: 'd' };

describe('src/main/problem-reports-wiring.ts', () => {
  afterEach(() => onErrorRecorded(null));

  it('shows notices while DevBar runs', () => {
    const { reports, banners } = wired(() => 'idle');
    expect(reports.assistantProposed(draft)).toBe(true);
    expect(banners).toEqual(['«Codex» ha detectado un problema']);
  });

  it('shows none once any shutdown has begun, a signal or a logoff included', () => {
    const { reports, banners } = wired(() => 'cleaning');
    expect(reports.assistantProposed(draft)).toBe(false);
    reports.errorRecorded({
      ts: '2026-12-02T10:00:00.000Z',
      level: 'error',
      source: 'main',
      message: 'shutdown cleanup: 1 service(s) still running',
      count: 1,
      session: 'S1',
    });
    expect(banners).toEqual([]);
    expect(reports.pending()).toEqual([]);
  });
});
