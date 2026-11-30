import { describe, expect, it, vi } from 'vitest';
import {
  createInstallSchedule,
  type ScheduledInstall,
} from '../src/main/install-schedule.js';
import type { ConfirmAnswer } from '../src/main/confirm-queue.js';

/** Local wall-clock dates, as the user's «HH:MM» means them. */
const at = (day: number, hour: number, minute = 0): Date =>
  new Date(2026, 10, day, hour, minute);

function harness(
  options: {
    stored?: ScheduledInstall | null;
    staged?: string | null;
    busy?: boolean;
    answer?: ConfirmAnswer;
    /** An answer that comes later, like an open modal's. */
    pending?: Promise<ConfirmAnswer>;
  } = {},
) {
  let clock = at(28, 12);
  let stored = options.stored ?? null;
  const calls: string[] = [];
  const asked: string[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const state = {
    staged: options.staged === undefined ? '1.3.0' : options.staged,
    busy: options.busy ?? false,
    /** The staged copy can be swapped in right now. */
    installable: true,
    /** What the headless install answers. */
    installResult: { ok: true } as { ok: boolean; error?: string },
    /** The config window is open, maybe with unsaved edits. */
    configOpen: false,
  };
  const schedule = createInstallSchedule({
    installSchedule: {
      getScheduledInstall: () => stored,
      saveScheduledInstall: (next) => {
        stored = next;
      },
    },
    confirmInstall: (version) => {
      asked.push(version);
      return (
        options.pending ??
        Promise.resolve(options.answer ?? { decision: 'cancel' })
      );
    },
    stagedVersion: () => state.staged,
    busy: () => state.busy,
    installable: () => state.installable,
    install: (resume) => {
      calls.push(resume ? 'install' : 'install:no-resume');
      return Promise.resolve(state.installResult);
    },
    ask: () => calls.push('ask'),
    changed: () => calls.push('changed'),
    configOpen: () => state.configOpen,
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
  const power = new Map<string, () => void>();
  schedule.follow({
    on: (event, listener) => power.set(event, listener),
  });
  return {
    schedule,
    /** powerMonitor's 'suspend': the machine goes to sleep. */
    suspend: () => power.get('suspend')?.(),
    /** powerMonitor's 'resume': the machine woke up. */
    wake: () => power.get('resume')?.(),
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
  describe('the install modal', () => {
    it('installs on «Reiniciar e instalar»', async () => {
      const h = harness({ answer: { decision: 'confirm', resume: false } });
      await expect(h.schedule.confirm('1.3.0')).resolves.toEqual({
        resume: false,
      });
      expect(h.asked).toEqual(['1.3.0']);
      expect(h.stored()).toBeNull();
    });

    it('persists the chosen time and arms it on «Posponer…»', async () => {
      const h = harness({
        answer: { decision: 'later', at: at(28, 22).getTime(), resume: false },
      });
      await expect(h.schedule.confirm('1.3.0')).resolves.toBeNull();
      expect(h.stored()).toEqual({
        version: '1.3.0',
        at: at(28, 22).toISOString(),
        resume: false,
      });
      expect(h.armed()).toHaveLength(1);
      expect(h.armed()[0]?.ms).toBe(10 * 60 * 60 * 1000);
      expect(h.calls).toContain('changed');
    });

    it('leaves nothing scheduled on «Ahora no»', async () => {
      const h = harness({ answer: { decision: 'cancel' } });
      await expect(h.schedule.confirm('1.3.0')).resolves.toBeNull();
      expect(h.stored()).toBeNull();
      expect(h.armed()).toEqual([]);
    });
  });

  describe('when the time comes', () => {
    it('installs the staged version, once, and forgets the schedule', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.fire();
      expect(h.calls.filter((c) => c === 'install')).toHaveLength(1);
      expect(h.stored()).toBeNull();
    });

    it('asks instead of installing while the config window is open, keeping the schedule', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.configOpen = true; // its unsaved edits would die with a restart
      h.fire();
      expect(h.calls).not.toContain('install');
      expect(h.calls).toContain('ask');
      expect(h.stored()).not.toBeNull();
    });

    it('installs with the resume choice the user made when postponing', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime(), false);
      h.fire();
      expect(h.calls).toContain('install:no-resume');
    });

    it('waits a minute while an update is mid-flight', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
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
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.staged = '1.4.0';
      h.fire();
      expect(h.calls).not.toContain('install');
      expect(h.stored()).toBeNull();
    });

    it('asks instead of restarting when the time passed while asleep', async () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.fire(at(29, 8)); // woke up the next morning
      expect(h.calls).not.toContain('install');
      expect(h.calls).toContain('ask');
      // Kept until the modal is answered: «Ahora no» drops it.
      expect(h.stored()?.version).toBe('1.3.0');
      await h.schedule.confirm('1.3.0');
      expect(h.stored()).toBeNull();
      expect(h.armed()).toEqual([]);
    });

    it('drops a missed time the user chose to install now', async () => {
      const h = harness({ answer: { decision: 'confirm', resume: true } });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.fire(at(29, 8));
      await expect(h.schedule.confirm('1.3.0')).resolves.toEqual({
        resume: true,
      });
      // An install that then fails asks in its own modal, not every minute.
      expect(h.stored()).toBeNull();
      expect(h.armed()).toEqual([]);
    });

    it('asks again when the missed-time modal stepped aside at once', async () => {
      const h = harness({ answer: { decision: 'cancel', yielded: true } });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.fire(at(29, 8));
      // A script's confirmation was open: the modal yielded unshown.
      await h.schedule.confirm('1.3.0');
      expect(h.stored()?.version).toBe('1.3.0');
      expect(h.armed()).toHaveLength(1);
      h.fire();
      expect(h.calls.filter((c) => c === 'ask')).toHaveLength(2);
      expect(h.calls).not.toContain('install');
    });

    it('asks again when the open missed-time modal steps aside for a script', async () => {
      let stepAside: (answer: ConfirmAnswer) => void = () => undefined;
      const h = harness({
        pending: new Promise((resolve) => {
          stepAside = resolve;
        }),
      });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.fire(at(29, 8));
      const answered = h.schedule.confirm('1.3.0'); // the modal is up
      h.state.busy = true; // …so the retry only waits
      h.fire();
      expect(h.calls.filter((c) => c === 'ask')).toHaveLength(1);
      h.state.busy = false;
      stepAside({ decision: 'cancel', yielded: true }); // a script's turn
      await answered;
      expect(h.stored()?.version).toBe('1.3.0');
      h.fire();
      expect(h.calls.filter((c) => c === 'ask')).toHaveLength(2);
    });

    it('asks when the machine slept, even if the timer then fired on time', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.suspend(); // the machine sleeps during the wait…
      h.fire(at(28, 22)); // …and the timer fires on time before the wake
      expect(h.calls).not.toContain('install');
      expect(h.calls).toContain('ask');
    });

    it('installs on time after a sleep whose wake already re-armed it', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.suspend();
      h.setClock(at(28, 21)); // woke before the deadline: timer recomputed
      h.wake();
      h.fire();
      expect(h.calls).toContain('install');
    });

    it('recomputes the timer from the wall clock on a wake', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.setClock(at(28, 21, 30)); // slept through most of the wait
      h.wake();
      expect(h.armed()).toHaveLength(1);
      expect(h.armed()[0]?.ms).toBe(30 * 60 * 1000);
    });

    it('asks on a wake even seconds after the time, never installing', async () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.setClock(new Date(at(28, 22).getTime() + 10_000));
      h.wake();
      expect(h.calls).toContain('ask');
      expect(h.calls).not.toContain('install');
      await h.schedule.confirm('1.3.0'); // «Ahora no»
      expect(h.armed()).toEqual([]);
      expect(h.stored()).toBeNull();
    });

    it('drops a due install the user declines in the modal it waited on', async () => {
      const h = harness({ answer: { decision: 'cancel' } });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.busy = true;
      h.fire(); // due while the install modal is up
      await h.schedule.confirm('1.3.0'); // …answered «Ahora no»
      expect(h.stored()).toBeNull();
      expect(h.armed()).toEqual([]);
    });

    it('asks about a missed time once a busy step ends', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.busy = true;
      h.setClock(at(28, 23));
      h.wake(); // missed, but a step is busy: kept pending
      expect(h.calls).not.toContain('ask');
      h.state.busy = false;
      h.fire();
      expect(h.calls).toContain('ask');
      expect(h.calls).not.toContain('install');
    });

    it('keeps a due install when its modal only stepped aside for another', async () => {
      const h = harness({ answer: { decision: 'cancel', yielded: true } });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.busy = true;
      h.fire(); // due while the install modal is up: busy retry armed
      await h.schedule.confirm('1.3.0'); // …which a script pushed aside
      expect(h.stored()?.version).toBe('1.3.0');
      expect(h.armed()).toHaveLength(1);
    });

    it('keeps a schedule still ahead when the modal says «Ahora no»', async () => {
      const h = harness({ answer: { decision: 'cancel' } });
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      await h.schedule.confirm('1.3.0');
      expect(h.stored()?.version).toBe('1.3.0');
    });

    it('asks when a busy retry fires late because the machine slept', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.busy = true;
      h.fire(); // on time, but busy: retries in a minute
      h.state.busy = false;
      h.fire(at(28, 23)); // the retry runs an hour late, before any wake
      expect(h.calls).toContain('ask');
      expect(h.calls).not.toContain('install');
    });

    it('asks on a wake during a busy retry instead of installing', () => {
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.busy = true;
      h.fire(); // on time, but busy: retries in a minute
      h.setClock(at(28, 23)); // the machine slept meanwhile
      h.state.busy = false;
      h.wake();
      expect(h.calls).toContain('ask');
      expect(h.calls).not.toContain('install');
    });
  });

  describe('a freshly staged version', () => {
    it('is held by a schedule for it that is still ahead', () => {
      const h = harness({
        stored: {
          version: '1.3.0',
          at: at(28, 22).toISOString(),
          resume: true,
        },
      });
      expect(h.schedule.holds('1.3.0')).toBe(true);
      expect(h.armed()).toHaveLength(1);
    });

    it('is asked about at a launch even seconds after its time', () => {
      const h = harness({
        stored: {
          version: '1.3.0',
          at: new Date(at(28, 12).getTime() - 5_000).toISOString(),
          resume: true,
        },
      });
      expect(h.schedule.holds('1.3.0')).toBe(false);
      expect(h.stored()).toBeNull();
    });

    it('is asked about when its time passed while DevBar was closed', () => {
      const h = harness({
        stored: {
          version: '1.3.0',
          at: at(27, 22).toISOString(),
          resume: true,
        },
      });
      expect(h.schedule.holds('1.3.0')).toBe(false);
      expect(h.stored()).toBeNull();
    });

    it('supersedes a schedule for an older version', () => {
      const h = harness({
        stored: {
          version: '1.2.0',
          at: at(28, 22).toISOString(),
          resume: true,
        },
      });
      expect(h.schedule.holds('1.3.0')).toBe(false);
      expect(h.stored()).toBeNull();
    });
  });

  it('keeps the schedule when the quit closes the modal it was asking in', async () => {
    let close: (answer: ConfirmAnswer) => void = () => undefined;
    const h = harness({
      pending: new Promise((resolve) => {
        close = resolve;
      }),
    });
    h.schedule.schedule('1.3.0', at(28, 22).getTime());
    h.fire(at(29, 8)); // missed: the modal asks
    const answered = h.schedule.confirm('1.3.0');
    h.schedule.stop();
    close({ decision: 'cancel' }); // the quit closed it
    await expect(answered).resolves.toBeNull();
    expect(h.stored()?.version).toBe('1.3.0');
    expect(h.armed()).toEqual([]);
  });

  it('stops for the quit: no timer, no rearm on wake, record kept', () => {
    const h = harness();
    h.schedule.schedule('1.3.0', at(28, 22).getTime());
    h.schedule.stop();
    expect(h.armed()).toEqual([]);
    h.wake();
    expect(h.armed()).toEqual([]);
    expect(h.stored()?.version).toBe('1.3.0');
  });

  describe('what it installs', () => {
    it('drops the schedule, asking nothing, when the staged copy cannot be installed', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.installable = false;
      h.fire();
      expect(h.calls).not.toContain('install');
      expect(h.calls).not.toContain('ask');
      expect(h.stored()).toBeNull();
      warn.mockRestore();
    });

    it('asks with the modal when the headless install fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.installResult = { ok: false, error: 'spawn failed' };
      h.fire();
      await Promise.resolve();
      expect(h.calls).toContain('install');
      expect(h.calls).toContain('ask');
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it('never asks about a missed time it could not install anyway', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const h = harness();
      h.schedule.schedule('1.3.0', at(28, 22).getTime());
      h.state.installable = false;
      h.setClock(at(28, 23));
      h.wake();
      expect(h.calls).not.toContain('ask');
      expect(h.stored()).toBeNull();
      warn.mockRestore();
    });
  });

  it('cancels a schedule and its timer', () => {
    const h = harness();
    h.schedule.schedule('1.3.0', at(28, 22).getTime());
    h.schedule.cancel();
    expect(h.stored()).toBeNull();
    expect(h.armed()).toEqual([]);
    expect(h.schedule.current()).toBeNull();
  });
});
