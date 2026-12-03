/**
 * The temporary-items store over a fake app: the fake runtime's groups and
 * workflows behind the config port, an in-memory audit log and list file,
 * and a clock whose timers only fire when a test says so.
 */
import { createAuditLog } from '../../src/main/mcp/audit-log.js';
import { createConfigChanges } from '../../src/main/mcp/config-changes.js';
import {
  createTemporaryItems,
  type TemporaryItem,
} from '../../src/main/mcp/temporary-items.js';
import type { TemporaryMark } from '../../src/ipc-contract/mcp-api.js';
import { fakeConfigPort, type FakeRuntime } from './mcp-fakes.js';

export interface FakeClock {
  now: number;
  /** Timers armed and not yet fired or cleared. */
  timers: { fn: () => void; ms: number }[];
  /** Moves the clock on and fires every timer that is due by then. */
  advance(ms: number): void;
}

function fakeClock(): FakeClock {
  const clock: FakeClock = {
    now: 1_000_000,
    timers: [],
    advance: (ms) => {
      clock.now += ms;
      // A timer armed `ms` ago is due; the store re-arms from `now`.
      for (const timer of clock.timers.splice(0))
        if (timer.ms <= ms) timer.fn();
        else {
          // The same handle, so the store can still clear it.
          timer.ms -= ms;
          clock.timers.push(timer);
        }
    },
  };
  return clock;
}

/**
 * The store, starting from what a previous run left: each entry is written
 * as given over a session «old» of Claude Code (no `until` is how a list
 * written before lifetimes looks).
 */
export function temporaryStore(
  runtime: FakeRuntime,
  leftover: (Partial<TemporaryItem> & Pick<TemporaryItem, 'slice'>)[] = [],
  { saveFails = false } = {},
) {
  const port = fakeConfigPort(runtime);
  const clock = fakeClock();
  const audit = createAuditLog({
    load: () => null,
    append: () => undefined,
    rewrite: () => undefined,
    now: () => clock.now,
    newId: () => String(Math.random()),
    retentionDays: () => 30,
    published: () => undefined,
    refreshed: () => undefined,
  });
  const pushes: TemporaryMark[][] = [];
  const file = {
    content: JSON.stringify(
      leftover.map((entry) => ({
        session: 'old',
        clientId: 'c1',
        clientName: 'Claude Code',
        ...entry,
      })),
    ),
  };
  const temporary = createTemporaryItems({
    load: () => file.content,
    save: (content) => {
      if (saveFails) throw new Error('EACCES: temporary.json');
      file.content = content;
    },
    changes: createConfigChanges(port),
    audit,
    changed: (marks) => pushes.push(marks),
    now: () => clock.now,
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      clock.timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      const index = clock.timers.indexOf(handle as FakeClock['timers'][0]);
      if (index >= 0) clock.timers.splice(index, 1);
    },
  });
  /** What the list holds on disk now. */
  const written = (): TemporaryItem[] =>
    JSON.parse(file.content) as TemporaryItem[];
  return { temporary, port, audit, file, pushes, clock, written };
}

/** Lets the queued removals run (each awaits the fake handlers). */
export async function drained(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
