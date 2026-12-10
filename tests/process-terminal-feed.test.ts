import { describe, expect, it } from 'vitest';
import { PtyChild } from '../src/process/pty-child.js';
import { TerminalFeed } from '../src/process/terminal-feed.js';
import { fakePtyModule, type FakePty } from './helpers/fake-pty.js';

function harness(cap?: number) {
  const pushed: { id: string; data: string; end: number }[] = [];
  const runs: number[] = [];
  const events: string[] = [];
  const feed = new TerminalFeed(
    {
      data: ({ id, data, end, run }) => {
        pushed.push({ id, data, end });
        runs.push(run);
      },
      input: (id) => events.push(`input:${id}`),
      ended: (id) => events.push(`ended:${id}`),
    },
    cap,
  );
  const module = fakePtyModule();
  const child = (): { child: PtyChild; pty: FakePty } => {
    const pty = module.spawn('sh', [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: '/',
      env: {},
    }) as FakePty;
    return { child: new PtyChild(pty), pty };
  };
  return { feed, pushed, runs, child, events };
}

describe('src/process/terminal-feed.ts', () => {
  it('reports a run it never saw as not interactive', () => {
    const { feed } = harness();
    expect(feed.snapshot('cmd:g:web')).toEqual({
      interactive: false,
      live: false,
      data: '',
      end: 0,
      run: 0,
      cols: 120,
      rows: 30,
    });
    expect(feed.write('cmd:g:web', 'x')).toBe(false);
    expect(feed.resize('cmd:g:web', 80, 24)).toBe(false);
  });

  it('keeps the raw output and pushes every chunk with its running offset', () => {
    const { feed, pushed, child } = harness();
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    pty.emit('\x1b[32mready\x1b[0m\r\n');
    pty.emit('? Pick one ›');
    expect(pushed.map((chunk) => chunk.end)).toEqual([16, 28]);
    expect(feed.snapshot('cmd:g:web')).toMatchObject({
      interactive: true,
      live: true,
      data: '\x1b[32mready\x1b[0m\r\n? Pick one ›',
      end: 28,
    });
  });

  it('drops the oldest output past its cap, from a line start', () => {
    const { feed, child } = harness(10);
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    pty.emit('first line\nsecond\nthird');
    const { data, end } = feed.snapshot('cmd:g:web');
    expect(data).toBe('third');
    expect(end).toBe(23);
  });

  it('keeps the tail when no line break falls inside the cap', () => {
    const { feed, child } = harness(4);
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    pty.emit('abcdefgh');
    expect(feed.snapshot('cmd:g:web').data).toBe('efgh');
  });

  it('lets the buffer grow a quarter past its cap before trimming again', () => {
    const { feed, child } = harness(8);
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    pty.emit('12345678');
    pty.emit('90');
    expect(feed.snapshot('cmd:g:web').data).toBe('1234567890');
    pty.emit('a');
    expect(feed.snapshot('cmd:g:web').data).toBe('4567890a');
  });

  it('writes keystrokes to a live run only', () => {
    const { feed, child } = harness();
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    expect(feed.write('cmd:g:web', '\x1b[B\r')).toBe(true);
    expect(feed.write('cmd:g:web', '')).toBe(false);
    expect(feed.write('cmd:g:web', 42)).toBe(false);
    pty.exit(0);
    expect(feed.write('cmd:g:web', 'y')).toBe(false);
    expect(pty.written).toEqual(['\x1b[B\r']);
    expect(feed.snapshot('cmd:g:web').live).toBe(false);
  });

  it('resizes a live run to sane whole dimensions only', () => {
    const { feed, child } = harness();
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    expect(feed.resize('cmd:g:web', 100, 40)).toBe(true);
    expect(feed.resize('cmd:g:web', 0, 40)).toBe(false);
    expect(feed.resize('cmd:g:web', 100.5, 40)).toBe(false);
    expect(feed.resize('cmd:g:web', 5000, 40)).toBe(false);
    expect(feed.resize('cmd:g:web', '80', 40)).toBe(false);
    expect(pty.sizes).toEqual([[100, 40]]);
    expect(feed.snapshot('cmd:g:web')).toMatchObject({ cols: 100, rows: 40 });
    pty.exit(0);
    expect(feed.resize('cmd:g:web', 90, 30)).toBe(false);
  });

  it('starts over on a new run and stops listening to the old one', () => {
    const { feed, pushed, runs, child } = harness();
    const first = child();
    feed.attach('cmd:g:web', first.child);
    first.pty.emit('old');
    const second = child();
    feed.attach('cmd:g:web', second.child);
    first.pty.emit('stale');
    second.pty.emit('new');
    expect(feed.snapshot('cmd:g:web')).toMatchObject({
      data: 'new',
      end: 3,
      run: 2,
    });
    expect(pushed.map((chunk) => chunk.data)).toEqual(['old', 'new']);
    expect(runs).toEqual([1, 2]);
  });

  it('tells who listens when the user types and when the run ends', () => {
    const { feed, child, events } = harness();
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    feed.write('cmd:g:web', 'y');
    pty.exit(0);
    feed.write('cmd:g:web', 'n');
    expect(events).toEqual(['input:cmd:g:web', 'ended:cmd:g:web']);
  });

  it('says nothing about a run it already replaced', () => {
    const { feed, child, events } = harness();
    const first = child();
    feed.attach('cmd:g:web', first.child);
    feed.attach('cmd:g:web', child().child);
    first.pty.exit(0);
    expect(events).toEqual([]);
  });

  it('forgets a run on request', () => {
    const { feed, child } = harness();
    const { child: run, pty } = child();
    feed.attach('cmd:g:web', run);
    pty.emit('x');
    feed.forget('cmd:g:web');
    expect(feed.snapshot('cmd:g:web').interactive).toBe(false);
  });
});
