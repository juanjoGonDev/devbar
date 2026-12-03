import { describe, expect, it } from 'vitest';
import type { TemporaryLifetime } from '../src/ipc-contract/mcp-api.js';
import type { TemporarySlice } from '../src/main/mcp/temporary-items.js';
import { makeAction, makeCommand, makeGroup } from './helpers/main-fakes.js';
import { fakeRuntime, type FakeRuntime } from './helpers/mcp-fakes.js';
import { drained, temporaryStore } from './helpers/temporary-fakes.js';

/**
 * When each lifetime goes: a session closing, DevBar quitting, the next
 * launch, a run ending (and its delay), a deadline. The removal itself —
 * backups, workflows that keep a pre-script, groups taking their contents —
 * is tests/main-mcp-temporary-items.test.ts.
 */

const MINUTE = 60_000;

/** Back holds a command, an action and a pre-script to make temporary. */
function app(): FakeRuntime {
  return fakeRuntime([
    makeGroup({
      id: 'back',
      name: 'Back',
      commands: [
        makeCommand({ id: 'api', name: 'API' }),
        makeCommand({ id: 'web', name: 'Web' }),
        makeCommand({ id: 'db', name: 'DB' }),
        makeCommand({ id: 'queue', name: 'Queue' }),
      ],
      actions: [makeAction({ id: 'build', name: 'Build' })],
    }),
  ]);
}

const command = (id: string): TemporarySlice => ({
  kind: 'command',
  groupId: 'back',
  id,
});

/** The commands Back still has. */
const left = (runtime: FakeRuntime): string[] =>
  runtime.groups[0]?.commands.map((c) => c.id) ?? [];

function added(
  until: TemporaryLifetime,
  slice: TemporarySlice,
  extra: { seconds?: number; session?: string } = {},
) {
  return {
    slice,
    session: extra.session ?? 's1',
    clientId: 'c1',
    clientName: 'Claude Code',
    until,
    ...(extra.seconds === undefined ? {} : { seconds: extra.seconds }),
  };
}

describe('src/main/mcp/temporary-items.ts', () => {
  describe('the list on disk', () => {
    it('reads a list written before lifetimes as items that end with their session', () => {
      const h = temporaryStore(app(), [
        { slice: command('api') },
        { slice: command('web'), until: 'forever' as TemporaryLifetime },
        // A deadline that cannot be read is past.
        { slice: command('db'), until: 'after_time' },
        { slice: command('queue'), until: 'after_run', seconds: 30 },
      ]);

      h.temporary.add(added('devbar_closes', { kind: 'workflow', id: 'w1' }));

      expect(
        h.written().map(({ until, seconds, dueAt }) => ({
          until,
          seconds,
          dueAt,
        })),
      ).toEqual([
        { until: 'session_ends' },
        { until: 'session_ends' },
        { until: 'after_time', dueAt: 0 },
        { until: 'after_run', seconds: 30 },
        { until: 'devbar_closes' },
      ]);
    });

    it('keeps an after_time deadline as an absolute time', () => {
      const h = temporaryStore(app());

      h.temporary.add(added('after_time', command('api'), { seconds: 90 }));
      h.temporary.add(added('after_run', command('web'), { seconds: 5 }));

      expect(h.written()).toEqual([
        expect.objectContaining({
          until: 'after_time',
          dueAt: h.clock.now + 90_000,
        }),
        expect.objectContaining({ until: 'after_run', seconds: 5 }),
      ]);
      expect(h.written()[0]).not.toHaveProperty('seconds');
      expect(h.written()[1]).not.toHaveProperty('dueAt');
    });
  });

  describe('when a session closes', () => {
    it("removes only that session's items that end with it", async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      h.temporary.add(added('session_ends', command('api')));
      h.temporary.add(added('devbar_closes', command('web')));
      h.temporary.add(added('after_run', command('db')));
      h.temporary.add(
        added('session_ends', command('queue'), { session: 's2' }),
      );

      await h.temporary.sessionClosed('s1');

      expect(left(runtime)).toEqual(['web', 'db', 'queue']);
    });
  });

  describe('when DevBar quits', () => {
    it('removes what goes with DevBar or a session, and keeps what has its own time', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('devbar_closes', command('api')));
      h.temporary.add(added('session_ends', command('web')));
      h.temporary.add(added('after_run', command('db')));
      h.temporary.add(added('after_time', command('queue'), { seconds: 60 }));

      await h.temporary.quit();

      expect(left(runtime)).toEqual(['db', 'queue']);
      expect(
        h.audit
          .list({ limit: 5 })
          .map((e) => e.summary)
          .sort(),
      ).toEqual([
        'temporal: borrado por DevBar al cerrarse',
        'temporal: borrado por DevBar al terminar la sesión',
      ]);
      // Nothing is removed after the quit: no deadline, no run ending.
      expect(h.clock.timers).toEqual([]);
      h.temporary.ran({
        kind: 'command',
        groupId: 'back',
        id: 'db',
        running: false,
      });
      h.clock.advance(MINUTE);
      await drained();
      expect(left(runtime)).toEqual(['db', 'queue']);
    });

    it('forgets an item that went with its temporary group', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      h.temporary.add(
        added('devbar_closes', { kind: 'group', groupId: 'back' }),
      );
      h.temporary.add(added('after_run', command('api')));

      await h.temporary.quit();

      expect(runtime.groups).toEqual([]);
      expect(h.temporary.list()).toEqual([]);
    });

    it('removes each item once when a session closes during the quit', async () => {
      const h = temporaryStore(app());
      h.temporary.add(added('session_ends', command('api')));

      await Promise.all([h.temporary.quit(), h.temporary.sessionClosed('s1')]);

      expect(h.port.invocations.map((i) => i.channel)).toEqual([
        'commands:delete',
      ]);
    });
  });

  describe('at launch', () => {
    it('removes what a previous run left behind and what fell due meanwhile', async () => {
      const runtime = app();
      const h = temporaryStore(runtime, [
        { slice: command('api'), until: 'devbar_closes' },
        { slice: command('web'), until: 'session_ends' },
        { slice: command('db'), until: 'after_time', dueAt: 999_999 },
        { slice: command('queue'), until: 'after_time', dueAt: 1_000_001 },
        // Its run ended, and the delay went by while DevBar was closed.
        {
          slice: { kind: 'action', groupId: 'back', id: 'build' },
          until: 'after_run',
          seconds: 5,
          dueAt: 999_000,
        },
      ]);

      await h.temporary.launch();

      expect(left(runtime)).toEqual(['queue']);
      expect(runtime.groups[0]?.actions).toEqual([]);
      expect(h.audit.list({ limit: 5 }).map((e) => e.summary)).toEqual(
        expect.arrayContaining([
          'temporal: borrado por DevBar al vencer su plazo',
          'temporal: borrado por DevBar tras ejecutarse',
        ]),
      );
      // The one still pending is kept, with its timer.
      expect(h.clock.timers.map((t) => t.ms)).toEqual([1]);
    });

    it('runs once per launch, however often it is asked', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('devbar_closes', command('api')));
      h.temporary.add(added('session_ends', command('web')));

      await h.temporary.launch();

      expect(left(runtime)).toEqual(['api', 'web', 'db', 'queue']);
    });

    it('never removes an after_run item that has not run', async () => {
      const runtime = app();
      const h = temporaryStore(runtime, [
        { slice: command('api'), until: 'after_run' },
      ]);

      await h.temporary.launch();
      h.clock.advance(365 * 24 * 60 * MINUTE);
      await drained();

      expect(left(runtime)).toContain('api');
    });
  });

  describe('after a run', () => {
    const run = (running: boolean) =>
      ({ kind: 'command', groupId: 'back', id: 'api', running }) as const;

    it('removes it right after its run ends, never while it runs', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('after_run', command('api')));

      h.temporary.ran(run(true));
      h.clock.advance(MINUTE);
      await drained();
      expect(left(runtime)).toContain('api');

      h.temporary.ran(run(false));
      h.clock.advance(0);
      await drained();
      expect(left(runtime)).not.toContain('api');
      expect(h.audit.list({ limit: 1 })[0]?.summary).toBe(
        'temporal: borrado por DevBar tras ejecutarse',
      );
    });

    it('waits its delay, and starts the countdown again when it runs again meanwhile', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('after_run', command('api'), { seconds: 600 }));

      h.temporary.ran(run(true));
      h.temporary.ran(run(false));
      // It wakes up every minute to look.
      expect(h.clock.timers.map((t) => t.ms)).toEqual([MINUTE]);
      h.clock.advance(9 * MINUTE);
      // Started again a minute before it was due: no countdown while it runs.
      h.temporary.ran(run(true));
      expect(h.clock.timers).toEqual([]);
      h.clock.advance(5 * MINUTE);
      h.temporary.ran(run(false));
      h.clock.advance(9 * MINUTE);
      await drained();
      expect(left(runtime)).toContain('api');

      h.clock.advance(MINUTE);
      await drained();
      expect(left(runtime)).not.toContain('api');
    });

    it('only hears the runs of its own item', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('after_run', command('api')));
      h.temporary.add(added('after_time', command('web'), { seconds: 60 }));

      h.temporary.ran({
        kind: 'command',
        groupId: 'back',
        id: 'web',
        running: false,
      });
      h.temporary.ran({
        kind: 'action',
        groupId: 'back',
        id: 'api',
        running: false,
      });
      h.temporary.ran({ kind: 'workflow', id: 'api', running: false });
      h.clock.advance(0);
      await drained();

      expect(left(runtime)).toContain('api');
      expect(left(runtime)).toContain('web');
    });

    it('removes, at launch, one whose run ended before it', async () => {
      const runtime = app();
      const h = temporaryStore(runtime, [
        { slice: command('api'), until: 'after_run' },
      ]);

      h.temporary.ran(run(false));
      await h.temporary.launch();

      expect(left(runtime)).not.toContain('api');
    });
  });

  describe('at a deadline', () => {
    it('removes it when it falls due while DevBar runs', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('after_time', command('api'), { seconds: 120 }));
      h.temporary.add(added('after_time', command('web'), { seconds: 60 }));

      expect(h.clock.timers.map((t) => t.ms)).toEqual([MINUTE]);
      h.clock.advance(MINUTE);
      await drained();
      expect(left(runtime)).toEqual(['api', 'db', 'queue']);

      expect(h.clock.timers.map((t) => t.ms)).toEqual([MINUTE]);
      h.clock.advance(MINUTE);
      await drained();
      expect(left(runtime)).toEqual(['db', 'queue']);
      expect(h.audit.list({ limit: 1 })[0]?.summary).toBe(
        'temporal: borrado por DevBar al vencer su plazo',
      );
    });

    it('catches, within a minute of waking up, a deadline that passed while the computer slept', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      const week = 7 * 24 * 60 * MINUTE;
      h.temporary.add(
        added('after_time', command('api'), { seconds: week / 1000 }),
      );

      // Asleep for a week: the clock moves on, the timers do not.
      h.clock.now += week;
      h.clock.advance(MINUTE);
      await drained();

      expect(left(runtime)).not.toContain('api');
    });

    it('finishes the removal when the audit cannot be written, without retrying it at once', async () => {
      const runtime = app();
      const h = temporaryStore(runtime);
      await h.temporary.launch();
      h.temporary.add(added('after_time', command('api'), { seconds: 60 }));
      h.audit.record = () => {
        throw new Error('ENOSPC: no space left on device');
      };

      h.clock.advance(MINUTE);
      await drained();

      expect(left(runtime)).not.toContain('api');
      expect(h.temporary.list()).toEqual([]);
      expect(h.clock.timers).toEqual([]);
    });

    it('keeps no timer before the launch, nor once nothing is pending', async () => {
      const h = temporaryStore(app());
      h.temporary.add(added('after_time', command('api'), { seconds: 60 }));
      expect(h.clock.timers).toEqual([]);

      await h.temporary.launch();
      expect(h.clock.timers).toHaveLength(1);
      h.clock.advance(MINUTE);
      await drained();
      expect(h.clock.timers).toEqual([]);
    });
  });
});
