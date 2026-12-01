import { describe, expect, it, vi } from 'vitest';
import {
  createConfirmQueue,
  type ConfirmWindowLike,
} from '../src/main/confirm-queue.js';
import { makeCommand, makeGroup, makePreScript } from './helpers/main-fakes.js';

interface Timer {
  fire: () => void;
  cleared: boolean;
}

function harness(openFailure: Error | null = null) {
  const windows: {
    token: string;
    win: ConfirmWindowLike & { closed: boolean };
  }[] = [];
  const timers: Timer[] = [];
  let seq = 0;
  const clock = { now: 1_000_000 };
  const queue = createConfirmQueue({
    openWindow: (token) => {
      if (openFailure) throw openFailure;
      const win = {
        closed: false,
        isDestroyed: () => win.closed,
        close: () => {
          win.closed = true;
        },
      };
      windows.push({ token, win });
      return win;
    },
    logo: () => 'data:image/png;base64,LOGO',
    newToken: () => `t${++seq}`,
    setTimer: (fn) => {
      const timer: Timer = { fire: fn, cleared: false };
      timers.push(timer);
      return timer as unknown as NodeJS.Timeout;
    },
    clearTimer: (timer) => {
      (timer as unknown as Timer).cleared = true;
    },
    now: () => clock.now,
    running: () => ({
      services: ['cmd:g1:web', 'cmd:g1:api'],
      actions: [],
      workflows: ['wf1'],
      labels: ['Deploy'],
    }),
  });
  return { queue, windows, timers, clock };
}

const script = makePreScript({
  name: 'vpn',
  command: 'connect',
  args: ['--fast'],
});

/** Let the serial chain's microtasks run so the next modal actually opens. */
const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('src/main/confirm-queue.ts', () => {
  describe('showConfirmModal', () => {
    it('registers the context BEFORE opening the window', () => {
      const { queue, windows } = harness();
      void queue.showConfirmModal(script, 'pipeline', 'API');
      expect(queue.getContext(windows[0]?.token ?? '')).toMatchObject({
        name: 'vpn',
        command: 'connect --fast',
        groupName: 'API',
        logo: 'data:image/png;base64,LOGO',
      });
    });

    it('resolves true on a confirm and closes the window', async () => {
      const { queue, windows } = harness();
      const pending = queue.showConfirmModal(script, 'pipeline', null);
      queue.resolveConfirm('t1', 'confirm');
      await expect(pending).resolves.toBe(true);
      expect(windows[0]?.win.closed).toBe(true);
    });

    it('resolves false on a cancel', async () => {
      const { queue } = harness();
      const pending = queue.showConfirmModal(script, 'pipeline', null);
      queue.resolveConfirm('t1', 'cancel');
      await expect(pending).resolves.toBe(false);
    });

    it('is safe to resolve twice', async () => {
      const { queue } = harness();
      const pending = queue.showConfirmModal(script, 'pipeline', null);
      queue.resolveConfirm('t1', 'confirm');
      queue.resolveConfirm('t1', 'cancel');
      await expect(pending).resolves.toBe(true);
    });

    it('arms no timer without a countdown', () => {
      const { queue, timers } = harness();
      void queue.showConfirmModal(script, 'pipeline', null);
      expect(timers).toHaveLength(0);
    });

    it('lets the authoritative timer decide when nobody answers', async () => {
      const { queue, timers } = harness();
      const pending = queue.showConfirmModal(
        makePreScript({ confirmSecs: 10, confirmOnTimeout: 'confirm' }),
        'pipeline',
        null,
      );
      timers[0]?.fire();
      await expect(pending).resolves.toBe(true);
    });

    it('clears the timer when a human answers first', () => {
      const { queue, timers } = harness();
      void queue.showConfirmModal(
        makePreScript({ confirmSecs: 10 }),
        'pipeline',
        null,
      );
      queue.resolveConfirm('t1', 'confirm');
      expect(timers[0]?.cleared).toBe(true);
    });
  });

  describe('getContext / hasPending', () => {
    it('knows nothing about an unknown token', () => {
      const { queue } = harness();
      expect(queue.getContext('nope')).toBeNull();
      expect(queue.hasPending('nope')).toBe(false);
    });

    it('forgets the token once it resolves', () => {
      const { queue } = harness();
      void queue.showConfirmModal(script, 'pipeline', null);
      expect(queue.hasPending('t1')).toBe(true);
      queue.resolveConfirm('t1', 'cancel');
      expect(queue.hasPending('t1')).toBe(false);
    });
  });

  describe('serial queue', () => {
    it('shows only one modal at a time', async () => {
      const { queue, windows } = harness();
      const first = queue.confirmScript(script, null);
      const second = queue.confirmScript(script, null);
      await tick();
      expect(windows).toHaveLength(1);
      queue.resolveConfirm('t1', 'confirm');
      await expect(first).resolves.toBe(true);
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(second).resolves.toBe(true);
    });
  });

  describe('cancelConfirm', () => {
    it('declines every pending pipeline confirmation', async () => {
      const { queue } = harness();
      const pending = queue.confirmScript(script, makeGroup());
      await tick();
      queue.cancelConfirm();
      await expect(pending).resolves.toBe(false);
    });

    it('pre-empts a pipeline job still queued behind the chain', async () => {
      const { queue, windows } = harness();
      const first = queue.confirmScript(script, null);
      await tick();
      const second = queue.confirmScript(script, null);
      queue.cancelConfirm();
      await expect(first).resolves.toBe(false);
      await expect(second).resolves.toBe(false);
      // The queued job declined instead of opening a second modal.
      expect(windows).toHaveLength(1);
    });

    it('leaves an interactive confirmation alone', async () => {
      const { queue } = harness();
      const pending = queue.confirmIfNeeded(
        makeCommand({ confirm: true }),
        makeGroup(),
      );
      await tick();
      queue.cancelConfirm();
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      await tick();
      expect(settled).toBe(false);
      queue.resolveConfirm('t1', 'confirm');
      await expect(pending).resolves.toBe(true);
    });

    it('does not pre-empt an interactive job queued behind a cancel', async () => {
      const { queue, windows } = harness();
      const pipeline = queue.confirmScript(script, null);
      await tick();
      const interactive = queue.confirmIfNeeded(
        makeCommand({ confirm: true }),
        null,
      );
      queue.cancelConfirm();
      await expect(pipeline).resolves.toBe(false);
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(interactive).resolves.toBe(true);
    });
  });

  describe('confirmInstall', () => {
    it('asks to restart and install the downloaded version, with no countdown', async () => {
      const { queue, timers } = harness();
      const answer = queue.confirmInstall('1.3.0');
      await tick();
      expect(queue.getContext('t1')).toEqual({
        name: 'DevBar v1.3.0',
        command: '',
        secs: null,
        onTimeout: 'cancel',
        logo: 'data:image/png;base64,LOGO',
        groupName: null,
        title: 'DevBar v1.3.0 está lista',
        detail:
          'Ya está descargada. DevBar se cerrará, se sustituirá por la nueva versión y volverá a abrirse sola.',
        confirmLabel: 'Reiniciar e instalar',
        cancelLabel: 'Ahora no',
        postpone: true,
        resumeCounts: { services: 2, actions: 0, workflows: 1 },
        resumeNames: ['Deploy'],
        clickToConfirm: true,
      });
      expect(timers).toHaveLength(0);
      queue.resolveConfirm('t1', 'confirm');
      await expect(answer).resolves.toEqual({
        decision: 'confirm',
        resume: true,
      });
    });

    it('carries the «Volver a iniciar…» choice with the answer', async () => {
      const { queue } = harness();
      const answer = queue.confirmInstall('1.3.0');
      await tick();
      queue.resolveConfirm('t1', 'confirm', { resume: false });
      await expect(answer).resolves.toEqual({
        decision: 'confirm',
        resume: false,
      });
    });

    it('answers «later» with the time the user chose', async () => {
      const { queue } = harness();
      const answer = queue.confirmInstall('1.3.0');
      await tick();
      queue.resolveConfirm('t1', 'later', {
        at: 1_800_000_000_000,
        resume: false,
      });
      await expect(answer).resolves.toEqual({
        decision: 'later',
        at: 1_800_000_000_000,
        resume: false,
      });
    });

    it('takes «later» with no time as «Ahora no»', async () => {
      const { queue } = harness();
      const answer = queue.confirmInstall('1.3.0');
      await tick();
      queue.resolveConfirm('t1', 'later');
      await expect(answer).resolves.toEqual({ decision: 'cancel' });
    });

    it('treats «later» on a script confirmation as a no', async () => {
      const { queue } = harness();
      const answer = queue.confirmIfNeeded(
        { ...script, confirm: true } as never,
        null,
      );
      await tick();
      queue.resolveConfirm('t1', 'later');
      await expect(answer).resolves.toBe(false);
    });

    it('waits its turn behind a script confirmation', async () => {
      const { queue, windows } = harness();
      void queue.confirmScript(script, null);
      const answer = queue.confirmInstall('1.3.0');
      await tick();
      expect(windows).toHaveLength(1);
      expect(queue.getContext('t1')?.name, 'the script opens first').toBe(
        'vpn',
      );
      queue.resolveConfirm('t1', 'cancel');
      await tick();
      expect(windows).toHaveLength(2);
      expect(queue.getContext('t2')?.title).toBe('DevBar v1.3.0 está lista');
      queue.resolveConfirm('t2', 'cancel');
      await expect(answer).resolves.toEqual({ decision: 'cancel' });
    });

    it('steps aside, unanswered, for a script confirmation', async () => {
      const { queue, windows } = harness();
      const install = queue.confirmInstall('1.3.0');
      await tick();
      const command = queue.confirmIfNeeded(
        makeCommand({ confirm: true }),
        null,
      );
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
      expect(windows[0]?.win.closed).toBe(true);
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(command).resolves.toBe(true);
    });

    it('steps aside before it ever shows when a script arrives first', async () => {
      const { queue, windows } = harness();
      const install = queue.confirmInstall('1.3.0');
      const command = queue.confirmIfNeeded(
        makeCommand({ confirm: true }),
        null,
      );
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
      await tick();
      expect(windows, 'only the script modal opened').toHaveLength(1);
      queue.resolveConfirm('t1', 'confirm');
      await expect(command).resolves.toBe(true);
    });

    it('steps aside while waiting its turn behind another confirmation', async () => {
      const { queue, windows } = harness();
      const first = queue.confirmScript(script, null);
      await tick();
      const install = queue.confirmInstall('1.3.0');
      const command = queue.confirmIfNeeded(
        makeCommand({ confirm: true }),
        null,
      );
      queue.resolveConfirm('t1', 'confirm');
      await expect(first).resolves.toBe(true);
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(command).resolves.toBe(true);
    });

    it('steps aside for a workflow confirmation', async () => {
      const { queue, windows } = harness();
      const install = queue.confirmInstall('1.3.0');
      await tick();
      const workflow = queue.confirmInteractive(script, null);
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(workflow).resolves.toBe(true);
    });

    it('steps aside for a pre-script as well', async () => {
      const { queue } = harness();
      const install = queue.confirmInstall('1.3.0');
      await tick();
      void queue.confirmScript(script, null);
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
    });

    it('stays open through a pipeline cancel, and off a phone', async () => {
      const { queue } = harness();
      void queue.confirmInstall('1.3.0');
      await tick();
      queue.cancelConfirm();
      expect(queue.hasPending('t1')).toBe(true);
      expect(queue.pending()).toEqual([]);
    });
  });

  describe('confirmInteractive', () => {
    it('opens at once, never waiting behind another confirmation', async () => {
      const { queue, windows } = harness();
      void queue.confirmScript(script, null);
      await tick();
      void queue.confirmInteractive(script, null);
      await tick();
      expect(
        windows,
        'a waiting workflow must not hold schedules back',
      ).toHaveLength(2);
    });

    it('is never covered by an install prompt that arrives after it', async () => {
      const { queue, windows } = harness();
      void queue.confirmInteractive(script, null);
      await tick();
      const install = queue.confirmInstall('1.3.0');
      await expect(install).resolves.toEqual({
        decision: 'cancel',
        yielded: true,
      });
      expect(windows).toHaveLength(1);
    });
  });

  describe('a window that cannot open', () => {
    it('leaves no stale entry behind', async () => {
      const { queue } = harness(new Error('no window'));
      await expect(queue.confirmInstall('1.3.0')).rejects.toThrow('no window');
      expect(queue.hasPending('t1')).toBe(false);
    });
  });

  describe('windowClosed', () => {
    it('is a cancel when the window just closes', async () => {
      const { queue } = harness();
      const install = queue.confirmInstall('1.3.0');
      await tick();
      queue.windowClosed('t1');
      await expect(install).resolves.toEqual({ decision: 'cancel' });
    });

    it('reports an install prompt that never loaded, instead of «Ahora no»', async () => {
      const { queue } = harness();
      const install = queue.confirmInstall('1.3.0');
      await tick();
      queue.windowClosed('t1', 'missing page');
      await expect(install).rejects.toThrow('missing page');
      expect(queue.hasPending('t1')).toBe(false);
    });

    it('reports a preview that never loaded too', async () => {
      const { queue } = harness();
      const preview = queue.previewInstall('1.3.0');
      await tick();
      queue.windowClosed('t1', 'missing page');
      await expect(preview).rejects.toThrow('missing page');
    });

    it('still cancels a script whose window never loaded', async () => {
      const { queue } = harness();
      const pending = queue.confirmInteractive(script, null);
      await tick();
      queue.windowClosed('t1', 'missing page');
      await expect(pending).resolves.toBe(false);
    });

    it('keeps the queue moving after a failed install prompt', async () => {
      const { queue, windows } = harness();
      const install = queue.confirmInstall('1.3.0');
      const next = queue.confirmInstall('1.4.0');
      await tick();
      queue.windowClosed('t1', 'missing page');
      await expect(install).rejects.toThrow('missing page');
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'cancel');
      await expect(next).resolves.toEqual({ decision: 'cancel' });
    });
  });

  describe('previewInstall', () => {
    it('shows the install modal, kept off a phone', async () => {
      const { queue } = harness();
      void queue.previewInstall('1.3.0');
      await tick();
      expect(queue.getContext('t1')).toMatchObject({
        title: 'DevBar v1.3.0 está lista',
        clickToConfirm: true,
      });
      expect(queue.pending()).toEqual([]);
    });

    it('steps aside, unanswered, for a real install prompt', async () => {
      const { queue, windows } = harness();
      const preview = queue.previewInstall('1.3.0');
      await tick();
      const install = queue.confirmInstall('1.3.0');
      await expect(preview).resolves.toBe(false);
      await tick();
      expect(windows).toHaveLength(2);
      queue.resolveConfirm('t2', 'confirm');
      await expect(install).resolves.toEqual({
        decision: 'confirm',
        resume: true,
      });
    });

    it('never shows ahead of a real install queued after it', async () => {
      const { queue, windows } = harness();
      void queue.confirmScript(script, null);
      await tick();
      const preview = queue.previewInstall('1.3.0');
      void queue.confirmInstall('1.3.0');
      queue.resolveConfirm('t1', 'confirm');
      await expect(preview).resolves.toBe(false);
      await tick();
      expect(windows).toHaveLength(2);
      expect(queue.getContext('t2')?.title).toBe('DevBar v1.3.0 está lista');
    });
  });

  describe('confirmIfNeeded', () => {
    it('lets an unguarded target through without a modal', async () => {
      const { queue, windows } = harness();
      await expect(queue.confirmIfNeeded(makeCommand(), null)).resolves.toBe(
        true,
      );
      await expect(queue.confirmIfNeeded(null, null)).resolves.toBe(true);
      await expect(queue.confirmIfNeeded(undefined, null)).resolves.toBe(true);
      expect(windows).toHaveLength(0);
    });

    it('shows the target command with its arguments and group', async () => {
      const { queue } = harness();
      void queue.confirmIfNeeded(
        makeCommand({ confirm: true, command: 'rm', args: ['-rf', 'build'] }),
        makeGroup({ name: 'API' }),
      );
      await tick();
      expect(queue.getContext('t1')).toMatchObject({
        command: 'rm -rf build',
        groupName: 'API',
      });
    });
  });

  describe('pending / onChange', () => {
    it('lists the open confirmation without the logo, with its deadline', () => {
      const { queue } = harness();
      void queue.showConfirmModal(
        makePreScript({
          name: 'migrate',
          command: 'pnpm',
          args: ['db:migrate'],
          confirmSecs: 42,
          confirmOnTimeout: 'cancel',
        }),
        'interactive',
        'Backend',
      );

      expect(queue.pending()).toEqual([
        {
          token: 't1',
          name: 'migrate',
          command: 'pnpm db:migrate',
          groupName: 'Backend',
          secs: 42,
          onTimeout: 'cancel',
          deadline: 1_000_000 + 42_000,
        },
      ]);
    });

    it('has no deadline for a confirmation that waits indefinitely', () => {
      const { queue } = harness();
      void queue.showConfirmModal(
        makePreScript({ confirmSecs: null }),
        'pipeline',
        null,
      );

      expect(queue.pending()[0]?.deadline).toBeNull();
    });

    it('is empty again once the confirmation is answered', () => {
      const { queue } = harness();
      void queue.showConfirmModal(script, 'pipeline', null);

      queue.resolveConfirm('t1', 'confirm');

      expect(queue.pending()).toEqual([]);
    });

    it('tells subscribers when a confirmation opens and when it closes', async () => {
      const { queue, timers } = harness();
      const changes: number[] = [];
      queue.onChange(() => changes.push(queue.pending().length));

      void queue.confirmIfNeeded(
        makeCommand({ confirm: true, confirmSecs: 5 }),
        makeGroup(),
      );
      await tick();
      timers[0]?.fire();

      expect(changes).toEqual([1, 0]);
    });

    it('says nothing for an answer to a confirmation that is already gone', () => {
      const { queue } = harness();
      void queue.showConfirmModal(script, 'pipeline', null);
      const changes = vi.fn();
      queue.onChange(changes);

      queue.resolveConfirm('t1', 'confirm');
      queue.resolveConfirm('t1', 'cancel');

      expect(changes).toHaveBeenCalledOnce();
    });

    it('stops telling a subscriber that unsubscribed', () => {
      const { queue } = harness();
      const changes = vi.fn();
      const unsubscribe = queue.onChange(changes);

      unsubscribe();
      void queue.showConfirmModal(script, 'pipeline', null);

      expect(changes).not.toHaveBeenCalled();
    });
  });

  describe('defaults', () => {
    it('mints a real token and uses real timers when none are injected', async () => {
      const opened: string[] = [];
      const queue = createConfirmQueue({
        openWindow: (token) => {
          opened.push(token);
          return { isDestroyed: () => false, close: vi.fn() };
        },
        logo: () => '',
      });
      const pending = queue.showConfirmModal(
        makePreScript({ confirmSecs: 0, confirmOnTimeout: 'cancel' }),
        'interactive',
        null,
      );
      await expect(pending).resolves.toBe(false);
      expect(opened[0]).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
});
