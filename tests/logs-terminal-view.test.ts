// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  createTerminalView,
  systemOf,
  type TerminalViewDeps,
  type WatchedRun,
} from '../renderer/logs/terminal-view.js';
import type { TerminalSnapshot } from '../src/ipc-contract/terminal-api.js';
import type {
  TerminalHost,
  TerminalHostOptions,
} from '../renderer/terminal/xterm-host.js';

interface FakeHost extends TerminalHost {
  out: string[];
  resets: number;
  input: boolean;
  focused: number;
  size: { cols: number; rows: number } | null;
  type(data: string): void;
  leave(): void;
}

function snapshot(partial: Partial<TerminalSnapshot> = {}): TerminalSnapshot {
  return {
    interactive: true,
    live: true,
    data: '',
    end: 0,
    run: 1,
    cols: 120,
    rows: 30,
    ...partial,
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(options: { preference?: boolean } = {}) {
  let focus = true;
  const button = document.createElement('button');
  const container = document.createElement('div');
  const snapshots = new Map<string, Promise<TerminalSnapshot>>();
  const writes: [string, string][] = [];
  const resizes: [string, number, number][] = [];
  const modes: boolean[] = [];
  const saved: boolean[] = [];
  let run: WatchedRun | null = null;
  let host: FakeHost | null = null;
  const deps: TerminalViewDeps = {
    button,
    container,
    api: {
      getTerminal: (id) => snapshots.get(id) ?? Promise.resolve(snapshot()),
      openTerminalLink: (url) => {
        writes.push(['link', url]);
        return Promise.resolve({ ok: true });
      },
      writeTerminal: (id, data) => {
        writes.push([id, data]);
        return Promise.resolve({ ok: true });
      },
      resizeTerminal: (id, cols, rows) => {
        resizes.push([id, cols, rows]);
        return Promise.resolve({ ok: true });
      },
    },
    mount: (_element, hostOptions: TerminalHostOptions) => {
      const fake: FakeHost = {
        out: [],
        resets: 0,
        input: true,
        focused: 0,
        size: { cols: 100, rows: 40 },
        write: (data) => fake.out.push(data),
        replay: (data) => fake.out.push(data),
        reset: () => {
          fake.resets += 1;
          fake.out = [];
        },
        fit: () => fake.size,
        focus: () => {
          fake.focused += 1;
        },
        setInputEnabled: (enabled) => {
          fake.input = enabled;
        },
        dispose: () => undefined,
        type: (data) => hostOptions.onInput(data),
        leave: () => hostOptions.onLeave(),
      };
      host = fake;
      return fake;
    },
    watched: () => run,
    hasFocus: () => focus,
    system: { platform: 'linux' },
    readPreference: () => options.preference ?? true,
    writePreference: (terminal) => saved.push(terminal),
    onModeChange: (terminal) => modes.push(terminal),
  };
  const view = createTerminalView(deps);
  return {
    view,
    button,
    container,
    snapshots,
    writes,
    resizes,
    modes,
    saved,
    host: () => host,
    watch: (next: WatchedRun | null) => {
      run = next;
    },
    focus: (next: boolean) => {
      focus = next;
    },
  };
}

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const WEB: WatchedRun = { id: 'cmd:g:web', startedAt: 1, running: true };
const API: WatchedRun = { id: 'cmd:g:api', startedAt: 2, running: true };

describe('renderer/logs/terminal-view.ts', () => {
  it('shows the terminal for an interactive run and replays its output', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'hi', end: 2 })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.button.hidden).toBe(false);
    expect(h.container.hidden).toBe(false);
    expect(h.view.isActive()).toBe(true);
    expect(h.host()?.out).toEqual(['hi']);
    expect(h.modes.at(-1)).toBe(true);
    expect(h.resizes).toEqual([['cmd:g:web', 100, 40]]);
  });

  it('keeps the line view for a run that has no terminal', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ interactive: false })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.button.hidden).toBe(true);
    expect(h.container.hidden).toBe(true);
    expect(h.host()).toBeNull();
    h.view.toggle();
    expect(h.saved).toEqual([]);
  });

  it('falls back to the line view when the snapshot cannot be read', async () => {
    const h = harness();
    h.snapshots.set('cmd:g:web', Promise.reject(new Error('gone')));
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.view.isActive()).toBe(false);
    expect(h.button.hidden).toBe(true);
  });

  it('treats a missing snapshot as a run with no terminal', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(undefined as unknown as TerminalSnapshot),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.view.isActive()).toBe(false);
  });

  it('switches to the terminal when a notice asks, for that service only', async () => {
    const h = harness({ preference: false });
    h.watch(WEB);
    h.view.sync();
    h.view.prefer('cmd:g:web');
    expect(h.view.isActive()).toBe(false);
    await flush();
    expect(h.view.isActive()).toBe(true);
    expect(h.host()?.focused).toBe(1);
    h.view.prefer('cmd:g:web');
    expect(h.host()?.focused).toBe(2);
    expect(h.saved).toEqual([]);
    h.watch(API);
    h.view.sync();
    await flush();
    expect(h.view.isActive()).toBe(false);
    h.view.prefer('cmd:g:web');
    expect(h.view.isActive()).toBe(false);
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.view.isActive()).toBe(false);
  });

  it('forgets a terminal request that found nothing to show', async () => {
    const h = harness({ preference: false });
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ interactive: false })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.view.prefer('cmd:g:web');
    h.watch(API);
    h.view.sync();
    await flush();
    expect(h.host()?.focused ?? 0).toBe(0);
  });

  it('starts on the line view when the reader chose it, and remembers a switch', async () => {
    const h = harness({ preference: false });
    h.watch(WEB);
    h.view.sync();
    await flush();
    expect(h.button.hidden).toBe(false);
    expect(h.button.getAttribute('aria-pressed')).toBe('false');
    expect(h.container.hidden).toBe(true);
    h.view.toggle();
    expect(h.view.isActive()).toBe(true);
    expect(h.saved).toEqual([true]);
    expect(h.host()?.focused).toBe(1);
    h.view.toggle();
    expect(h.view.isActive()).toBe(false);
    expect(h.saved).toEqual([true, false]);
  });

  it('appends pushed output once, trimming what the snapshot already holds', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'abc', end: 3 })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.view.receive({ id: 'cmd:g:web', data: 'bc', end: 3, run: 1 });
    h.view.receive({ id: 'cmd:g:web', data: 'cde', end: 5, run: 1 });
    h.view.receive({ id: 'cmd:g:api', data: 'x', end: 6, run: 1 });
    h.view.receive({ id: 'cmd:g:web', data: 'f', end: 6, run: 1 });
    expect(h.host()?.out).toEqual(['abc', 'de', 'f']);
  });

  it('reloads when output went missing between the snapshot and the stream', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'abc', end: 3 })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'abcdefghi', end: 9 })),
    );
    h.view.receive({ id: 'cmd:g:web', data: 'hi', end: 9, run: 1 });
    await flush();
    h.view.receive({ id: 'cmd:g:web', data: 'j', end: 10, run: 1 });
    expect(h.host()?.out).toEqual(['abcdefghi', 'j']);
  });

  it('reloads instead of drawing a restarted run over the old screen', async () => {
    const h = harness();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'old run', end: 7 })),
    );
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'new run', end: 7, run: 2 })),
    );
    h.view.receive({ id: 'cmd:g:web', data: 'new run', end: 7, run: 2 });
    h.view.receive({ id: 'cmd:g:web', data: 'x', end: 8, run: 0 });
    await flush();
    expect(h.host()?.out).toEqual(['new run']);
    h.view.receive({ id: 'cmd:g:web', data: 'stale', end: 12, run: 1 });
    h.view.receive({ id: 'cmd:g:web', data: '!', end: 8, run: 2 });
    expect(h.host()?.out).toEqual(['new run', '!']);
  });

  it('holds output that arrives while the snapshot loads', async () => {
    const h = harness();
    const pending = deferred<TerminalSnapshot>();
    h.snapshots.set('cmd:g:web', pending.promise);
    h.watch(WEB);
    h.view.sync();
    h.view.receive({ id: 'cmd:g:web', data: 'ab', end: 2, run: 1 });
    h.view.receive({ id: 'cmd:g:web', data: 'cd', end: 4, run: 1 });
    h.view.receive({ id: 'cmd:g:api', data: 'x', end: 1, run: 1 });
    pending.resolve(snapshot({ data: 'abc', end: 3 }));
    await flush();
    expect(h.host()?.out).toEqual(['abc', 'd']);
  });

  it('sends keystrokes to a live run and stops once it ends', async () => {
    const h = harness();
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.host()?.type('\x1b[B');
    h.watch({ ...WEB, running: false });
    h.view.sync();
    h.host()?.type('\r');
    await flush();
    expect(h.writes).toEqual([['cmd:g:web', '\x1b[B']]);
    expect(h.host()?.input).toBe(false);
  });

  it('sends a large paste in order, in pieces the terminal accepts', async () => {
    const h = harness();
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.host()?.type('a'.repeat(40 * 1024) + 'b'.repeat(30 * 1024));
    h.host()?.type('!');
    await flush();
    expect(h.writes.map(([, data]) => data.length)).toEqual([
      32 * 1024,
      32 * 1024,
      6 * 1024,
      1,
    ]);
    expect(h.writes.map(([, data]) => data).join('')).toBe(
      'a'.repeat(40 * 1024) + 'b'.repeat(30 * 1024) + '!',
    );
  });

  it('reloads on a new run and drops a stale load', async () => {
    const h = harness();
    const slow = deferred<TerminalSnapshot>();
    h.snapshots.set('cmd:g:web', slow.promise);
    h.watch(WEB);
    h.view.sync();
    h.snapshots.set(
      'cmd:g:web',
      Promise.resolve(snapshot({ data: 'new', end: 3 })),
    );
    h.watch({ ...WEB, startedAt: 2 });
    h.view.sync();
    await flush();
    slow.resolve(snapshot({ data: 'old', end: 3 }));
    await flush();
    expect(h.host()?.out).toEqual(['new']);
    expect(h.host()?.resets).toBe(1);
  });

  it('does nothing when the same run is synced again', async () => {
    const h = harness();
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.view.sync();
    await flush();
    expect(h.host()?.resets).toBe(1);
  });

  it('hides the terminal for a merged scope', async () => {
    const h = harness();
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.watch(null);
    h.view.sync();
    expect(h.button.hidden).toBe(true);
    expect(h.container.hidden).toBe(true);
    expect(h.modes.at(-1)).toBe(false);
  });

  it('resizes only when the fitted size changes, and never an ended run', async () => {
    const h = harness();
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.view.refit();
    const host = h.host();
    if (host) host.size = { cols: 90, rows: 20 };
    h.view.refit();
    if (host) host.size = null;
    h.view.refit();
    expect(h.resizes).toEqual([
      ['cmd:g:web', 100, 40],
      ['cmd:g:web', 90, 20],
    ]);
  });

  it('lets only the focused window size the terminal, and claims it on focus', async () => {
    const h = harness();
    h.focus(false);
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.view.refit();
    expect(h.resizes).toEqual([]);
    h.focus(true);
    h.view.focused();
    h.view.focused();
    expect(h.resizes).toEqual([
      ['cmd:g:web', 100, 40],
      ['cmd:g:web', 100, 40],
    ]);
  });

  it('hands the keyboard back to the toolbar on F6', async () => {
    const h = harness();
    document.body.append(h.button);
    h.watch(WEB);
    h.view.sync();
    await flush();
    h.host()?.leave();
    expect(document.activeElement).toBe(h.button);
    h.button.remove();
  });

  it('reads the Windows build xterm needs from the OS version', () => {
    expect(systemOf('win32', '10.0.22631')).toEqual({
      platform: 'win32',
      windowsBuild: 22631,
    });
    expect(systemOf('win32', '10.0')).toEqual({ platform: 'win32' });
    expect(systemOf('darwin', '14.5.0')).toEqual({ platform: 'darwin' });
    expect(systemOf('win32', undefined)).toEqual({ platform: 'win32' });
  });

  it('gives the keyboard back to the terminal after a restart reloads it', async () => {
    const h = harness();
    document.body.append(h.container);
    const field = document.createElement('textarea');
    h.container.append(field);
    h.watch(WEB);
    h.view.sync();
    await flush();
    field.focus();
    const before = h.host()?.focused ?? 0;
    h.view.receive({ id: 'cmd:g:web', data: 'x', end: 1, run: 2 });
    await flush();
    expect(h.host()?.focused).toBe(before + 1);
    h.container.remove();
  });
});
