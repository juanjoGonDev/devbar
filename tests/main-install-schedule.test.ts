import { describe, expect, it } from 'vitest';
import {
  createInstallSchedule,
  isClockTime,
  nextInstallAt,
  type ScheduledInstall,
} from '../src/main/install-schedule.js';

/** Local wall-clock dates, as the user's «HH:MM» means them. */
const at = (day: number, hour: number, minute = 0): Date =>
  new Date(2026, 10, day, hour, minute);

function harness(
  options: {
    stored?: ScheduledInstall | null;
    staged?: string | null;
    busy?: boolean;
    time?: string;
    answer?: 'confirm' | 'later' | 'cancel';
  } = {},
) {
  let clock = at(28, 12);
  let stored = options.stored ?? null;
  const calls: string[] = [];
  const asked: { version: string; time: string }[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const state = {
    staged: options.staged === undefined ? '1.3.0' : options.staged,
    busy: options.busy ?? false,
  };
  const schedule = createInstallSchedule({
    store: {
      getScheduledInstall: () => stored,
      saveScheduledInstall: (next) => {
        stored = next;
      },
      getGlobalSettings: () => ({ updateInstallTime: options.time ?? '22:00' }),
    },
    confirmInstall: (version, time) => {
      asked.push({ version, time });
      return Promise.resolve(options.answer ?? 'cancel');
    },
    stagedVersion: () => state.staged,
    busy: () => state.busy,
    install: () => calls.push('install'),
    ask: () => calls.push('ask'),
    changed: () => calls.push('changed'),
    now: () => clock,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  });
  return {
    schedule,
    calls,
    asked,
    state,
    stored: () => stored,
    /** The armed timer: fires it after moving the clock to its deadline. */
    fire: (to?: Date) => {
      const live = timers.filter((t) => !t.cleared).at(-1);
      if (!live) throw new Error('no timer armed');
      clock = to ?? new Date(clock.getTime() + live.ms);
      live.cleared = true;
      live.fn();
    },
    armed: () => timers.filter((t) => !t.cleared),
    setClock: (to: Date) => {
      clock = to;
    },
  };
}

describe('src/main/install-schedule.ts', () => {
  describe('isClockTime', () => {
    it('accepts a 24-hour HH:MM and nothing else', () => {
      expect(isClockTime('22:00')).toBe(true);
      expect(isClockTime('00:05')).toBe(true);
      for (const bad of ['24:00', '9:00', '12:60', '22:00:00', 2200, null])
        expect(isClockTime(bad)).toBe(false);
    });
  });

  describe('nextInstallAt', () => {
    it('is later today when the time has not come yet', () => {
      expect(nextInstallAt('22:00', at(28, 12))).toEqual(at(28, 22));
    });

    it('is tomorrow when the time already passed today', () => {
      expect(nextInstallAt('09:30', at(28, 12))).toEqual(at(29, 9, 30));
    });

    it('is tomorrow when it is exactly that time now', () => {
      expect(nextInstallAt('12:00', at(28, 12))).toEqual(at(29, 12));
    });
  });

  describe('the install modal', () => {
    it('offers the configured time and installs on «Reiniciar e instalar»', async () => {
      const h = harness({ answer: 'confirm', time: '21:15' });
      await expect(h.schedule.confirm('1.3.0')).resolves.toBe(true);
      expect(h.asked).toEqual([{ version: '1.3.0', time: '21:15' }]);
      expect(h.stored()).toBeNull();
    });

    it('persists the schedule and arms it on «Instalar a las HH:MM»', async () => {
      const h = harness({ answer: 'later' });
      await expect(h.schedule.confirm('1.3.0')).resolves.toBe(false);
      expect(h.stored()).toEqual({
        version: '1.3.0',
        at: at(28, 22).toISOString(),
      });
      expect(h.armed()).toHaveLength(1);
      expect(h.armed()[0]?.ms).toBe(10 * 60 * 60 * 1000);
      expect(h.calls).toContain('changed');
    });

    it('leaves nothing scheduled on «Ahora no»', async () => {
      const h = harness({ answer: 'cancel' });
      await expect(h.schedule.confirm('1.3.0')).resolves.toBe(false);
      expect(h.stored()).toBeNull();
      expect(h.armed()).toEqual([]);
    });
  });

  describe('when the time comes', () => {
    it('installs the staged version, once, and forgets the schedule', () => {
      const h = harness();
      h.schedule.schedule('1.3.0');
      h.fire();
      expect(h.calls.filter((c) => c === 'install')).toHaveLength(1);
      expect(h.stored()).toBeNull();
    });

    it('waits a minute while an update is mid-flight', () => {
      const h = harness();
      h.schedule.schedule('1.3.0');
      h.state.busy = true;
      h.fire();
      expect(h.calls).not.toContain('install');
      expect(h.armed()[0]?.ms).toBe(60_000);
      h.state.busy = false;
      h.fire();
      expect(h.calls).toContain('install');
    });

    it('drops the schedule when a newer version is staged instead', () => {
      const h = harness();
      h.schedule.schedule('1.3.0');
      h.state.staged = '1.4.0';
      h.fire();
      expect(h.calls).not.toContain('install');
      expect(h.stored()).toBeNull();
    });

    it('asks instead of restarting when the time passed while asleep', () => {
      const h = harness();
      h.schedule.schedule('1.3.0');
      h.fire(at(29, 8)); // woke up the next morning
      expect(h.calls).not.toContain('install');
      expect(h.calls).toContain('ask');
      expect(h.stored()).toBeNull();
    });

    it('recomputes the timer from the wall clock on resume', () => {
      const h = harness();
      h.schedule.schedule('1.3.0');
      h.setClock(at(28, 21, 30)); // slept through most of the wait
      h.schedule.arm();
      expect(h.armed()).toHaveLength(1);
      expect(h.armed()[0]?.ms).toBe(30 * 60 * 1000);
    });
  });

  describe('a freshly staged version', () => {
    it('is held by a schedule for it that is still ahead', () => {
      const h = harness({
        stored: { version: '1.3.0', at: at(28, 22).toISOString() },
      });
      expect(h.schedule.holds('1.3.0')).toBe(true);
      expect(h.armed()).toHaveLength(1);
    });

    it('is asked about when its time passed while DevBar was closed', () => {
      const h = harness({
        stored: { version: '1.3.0', at: at(27, 22).toISOString() },
      });
      expect(h.schedule.holds('1.3.0')).toBe(false);
      expect(h.stored()).toBeNull();
    });

    it('supersedes a schedule for an older version', () => {
      const h = harness({
        stored: { version: '1.2.0', at: at(28, 22).toISOString() },
      });
      expect(h.schedule.holds('1.3.0')).toBe(false);
      expect(h.stored()).toBeNull();
    });
  });

  it('cancels a schedule and its timer', () => {
    const h = harness();
    h.schedule.schedule('1.3.0');
    h.schedule.cancel();
    expect(h.stored()).toBeNull();
    expect(h.armed()).toEqual([]);
    expect(h.schedule.current()).toBeNull();
  });
});
