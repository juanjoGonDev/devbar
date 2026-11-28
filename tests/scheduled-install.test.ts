import { describe, expect, it } from 'vitest';
import { scheduledInstallWhen } from '../renderer/scheduled-install.js';
import type { UpdateStatus } from '../src/ipc-contract.js';

const now = new Date(2026, 10, 28, 12, 10);

function status(at: Date, staged = '9.9.9'): UpdateStatus {
  return {
    available: null,
    staged: { version: staged, appPath: '/tmp/DevBar.app' },
    lastCheckAt: null,
    currentVersion: '1.0.0',
    phase: { state: 'idle' },
    scheduledInstall: { version: '9.9.9', at: at.toISOString(), resume: true },
  };
}

describe('renderer/scheduled-install.ts', () => {
  it('says only the time for today', () => {
    expect(scheduledInstallWhen(status(new Date(2026, 10, 28, 22)), now)).toBe(
      'a las 22:00',
    );
  });

  it('names the day when it is not today', () => {
    expect(scheduledInstallWhen(status(new Date(2026, 10, 29, 9)), now)).toBe(
      'mañana a las 09:00',
    );
    expect(scheduledInstallWhen(status(new Date(2026, 10, 30, 9)), now)).toBe(
      'pasado mañana a las 09:00',
    );
  });

  it('says nothing about a schedule for a version no longer staged', () => {
    expect(
      scheduledInstallWhen(status(new Date(2026, 10, 28, 22), '9.9.8'), now),
    ).toBeNull();
  });
});
