// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  byId,
  HANG,
  NOW,
  settle,
  startLinked,
  state,
  tabButton,
  tap,
  tapId,
  text,
  type PageHarness,
} from './helpers/remote-page.js';
import { stageLive } from '../renderer/remote/logs-tab.js';
import type { RemoteLogLine } from '../src/ipc-contract/remote-wire.js';

/**
 * «Logs»: one process at a time, its tail first, then live lines over the
 * event stream — subscribed only while the tab is on screen.
 */

const line = (
  seq: number,
  msg: string,
  level: 'warn' | 'error' | null = null,
) => ({
  seq,
  ts: NOW + seq * 1000,
  level,
  line: msg,
});

const TAIL = {
  id: 'cmd:g1:api',
  seq: 3,
  lines: [
    line(1, 'ready'),
    line(2, 'careful', 'warn'),
    line(3, 'boom', 'error'),
  ],
};

async function openLogs(h: PageHarness, tail: unknown = TAIL): Promise<void> {
  h.answer('logs', { status: 200, body: tail });
  tap(tabButton('logs'));
  await settle();
}

const shown = (): string[] =>
  [...document.querySelectorAll('#log-panel .log-line .msg')].map(
    (node) => node.textContent ?? '',
  );
const select = () => byId<HTMLSelectElement>('log-process');

describe('renderer/remote/logs-tab.ts', () => {
  it('offers every command and action, grouped, and starts on a running one', async () => {
    const h = await startLinked();
    await openLogs(h);

    const groups = [...select().querySelectorAll('optgroup')];
    expect(groups.map((g) => g.label)).toEqual(['Backend', 'Docs']);
    expect([...select().options].map((o) => o.textContent)).toEqual([
      'API',
      'Cola de jobs',
      'Seed de datos',
      'Astro dev',
    ]);
    expect(select().value).toBe('cmd:g1:api');
  });

  it('shows the tail with its times and levels', async () => {
    const h = await startLinked();
    await openLogs(h);

    expect(h.callsTo('logs').map((c) => c.body)).toEqual([
      { id: 'cmd:g1:api', tail: 300 },
    ]);
    expect(shown()).toEqual(['ready', 'careful', 'boom']);
    const rows = document.querySelectorAll('#log-panel .log-line');
    expect(rows[0]?.querySelector('.ts')?.textContent).toBe('10:12:41');
    expect(rows[1]?.classList.contains('is-warn')).toBe(true);
    expect(rows[2]?.classList.contains('is-error')).toBe(true);
  });

  it('subscribes to the live lines only while the tab is open', async () => {
    const h = await startLinked();
    await openLogs(h);
    expect(h.callsTo('logs.subscribe').map((c) => c.body)).toEqual([
      { id: 'cmd:g1:api' },
    ]);

    tap(tabButton('groups'));
    await settle();

    expect(h.callsTo('logs.subscribe').at(-1)?.body).toEqual({ id: null });
    // One stream all along: switching processes never reopens it.
    expect(h.sources).toHaveLength(1);
  });

  it('appends live lines once, after the tail it already has', async () => {
    const h = await startLinked();
    await openLogs(h);

    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [line(3, 'boom', 'error'), line(4, 'again')],
    });
    h.source().emit('log', { id: 'cmd:g1:other', lines: [line(9, 'no')] });

    expect(shown()).toEqual(['ready', 'careful', 'boom', 'again']);
  });

  it('swaps a live redraw into the line it rewrites', async () => {
    // A progress bar: each frame replaces the one before it, even when the
    // frames arrive in the same batch.
    const h = await startLinked();
    await openLogs(h);

    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [
        { ...line(4, 'upload 10%'), replaces: 3 },
        { ...line(5, 'upload 60%'), replaces: 4 },
      ],
    });
    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [{ ...line(6, 'upload 100%'), replaces: 5 }],
    });

    expect(shown()).toEqual(['ready', 'careful', 'upload 100%']);
    expect(text('count-all')).toBe('3');
    expect(text('count-error')).toBe('0');
  });

  it('keeps a live redraw that lands while the tail is still on its way', async () => {
    // The tail and the stream travel apart: a frame drawn after the tail was
    // read can reach the phone before it does.
    const h = await startLinked();
    h.answer('logs', {
      status: 200,
      body: {
        id: 'cmd:g1:api',
        seq: 2,
        lines: [line(1, 'ready'), line(2, 'upload 10%')],
      },
    });
    tap(tabButton('logs'));
    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [{ ...line(3, 'upload 60%'), replaces: 2 }],
    });
    await settle();
    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [{ ...line(4, 'upload 100%'), replaces: 3 }],
    });

    expect(shown()).toEqual(['ready', 'upload 100%']);
  });

  it('keeps one progress row when a long redraw chain lands before an older tail', async () => {
    const h = await startLinked();
    h.answer('logs', {
      status: 200,
      body: {
        id: 'cmd:g1:api',
        seq: 2,
        lines: [line(1, 'ready'), line(2, 'upload 0')],
      },
    });
    tap(tabButton('logs'));
    for (let seq = 3; seq <= 1502; seq += 1)
      h.source().emit('log', {
        id: 'cmd:g1:api',
        lines: [{ ...line(seq, `upload ${seq}`), replaces: seq - 1 }],
      });
    await settle();

    expect(shown()).toEqual(['ready', 'upload 1502']);
  });

  it('keeps one progress row when the tail already holds a later link of the chain', async () => {
    const h = await startLinked();
    h.answer('logs', {
      status: 200,
      body: {
        id: 'cmd:g1:api',
        seq: 3,
        lines: [line(1, 'ready'), line(3, 'upload 3')],
      },
    });
    tap(tabButton('logs'));
    for (let seq = 3; seq <= 5; seq += 1)
      h.source().emit('log', {
        id: 'cmd:g1:api',
        lines: [{ ...line(seq, `upload ${seq}`), replaces: seq - 1 }],
      });
    await settle();

    expect(shown()).toEqual(['ready', 'upload 5']);
  });

  it('holds at most a tail worth of live lines while the tail is on its way', () => {
    // A stalled tail request must not let a chatty process grow the queue
    // without bound; a progress bar takes one entry, however many redraws.
    const held: RemoteLogLine[] = [];
    for (let seq = 1; seq <= 1500; seq += 1)
      stageLive(held, line(seq, `line ${seq}`));
    for (let seq = 1501; seq <= 1600; seq += 1)
      stageLive(held, { ...line(seq, `bar ${seq}`), replaces: seq - 1 });

    expect(held).toHaveLength(1000);
    expect(held.at(-1)).toMatchObject({ seq: 1600, replaces: 1500 });
    expect(held.at(-2)?.seq).toBe(1499);
  });

  it('shows the live lines it held once a stalled tail request runs out of time', async () => {
    const h = await startLinked();
    h.answer('logs', HANG);
    tap(tabButton('logs'));
    await settle();
    h.source().emit('log', {
      id: 'cmd:g1:api',
      lines: [line(7, 'still compiling')],
    });
    await settle();
    expect(shown()).toEqual([]);

    await h.tick(); // the tail's deadline

    expect(shown()).toEqual(['still compiling']);
  });

  it('filters by level, with the counts of each', async () => {
    const h = await startLinked();
    await openLogs(h);

    expect(text('count-all')).toBe('3');
    expect(text('count-warn')).toBe('1');
    expect(text('count-error')).toBe('1');
    tap(document.querySelector('[data-filter="warn"]'));

    expect(shown()).toEqual(['careful']);
    expect(
      document
        .querySelector('[data-filter="warn"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('says when a filter leaves nothing', async () => {
    const h = await startLinked();
    await openLogs(h, { id: 'cmd:g1:api', seq: 1, lines: [line(1, 'ready')] });

    tap(document.querySelector('[data-filter="error"]'));

    expect(byId('log-empty').hidden).toBe(false);
    expect(text('log-empty')).toBe('Sin errores en este proceso.');
    tap(document.querySelector('[data-filter="warn"]'));
    expect(text('log-empty')).toBe('Sin warnings en este proceso.');
  });

  it('says a stopped process with no lines has to be started', async () => {
    const h = await startLinked();
    await openLogs(h, { id: 'cmd:g1:api', seq: 0, lines: [] });
    h.answer('logs', {
      status: 200,
      body: { id: 'cmd:g1:jobs', seq: 0, lines: [] },
    });

    select().value = 'cmd:g1:jobs';
    select().dispatchEvent(new Event('change'));
    await settle();

    expect(text('log-empty')).toBe(
      'Proceso detenido. Inícialo para ver sus logs.',
    );
    expect(h.callsTo('logs.subscribe').at(-1)?.body).toEqual({
      id: 'cmd:g1:jobs',
    });
  });

  it('stops following the tail while the user reads further up', async () => {
    const h = await startLinked();
    await openLogs(h);
    const panel = byId('log-panel');
    Object.defineProperty(panel, 'scrollHeight', {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(panel, 'clientHeight', {
      value: 400,
      configurable: true,
    });
    // jsdom has no layout: give the panel a scroll position it keeps.
    Object.defineProperty(panel, 'scrollTop', {
      value: 100,
      writable: true,
      configurable: true,
    });
    panel.dispatchEvent(new Event('scroll'));

    h.source().emit('log', { id: 'cmd:g1:api', lines: [line(4, 'more')] });

    expect(panel.scrollTop).toBe(100);
    expect(byId('log-follow').hidden).toBe(false);
    tapId('log-follow');
    expect(panel.scrollTop).toBe(2000);
    expect(byId('log-follow').hidden).toBe(true);
  });

  it('restarts a command: stop, then start', async () => {
    const h = await startLinked();
    await openLogs(h);
    h.answer('process.stop', { status: 200, body: { ok: true } });
    h.answer('process.start', { status: 200, body: { ok: true } });

    tapId('log-restart');
    await settle();

    expect(
      h.calls.map((c) => c.op).filter((op) => op.startsWith('process.')),
    ).toEqual(['process.stop', 'process.start']);
  });

  it('offers to stop a running process and to start a stopped one', async () => {
    const h = await startLinked();
    await openLogs(h);
    h.answer('process.stop', { status: 200, body: { ok: true } });

    expect(text('log-toggle')).toBe('Detener');
    tapId('log-toggle');
    await settle();
    const next = state();
    const api = next.groups[0]?.commands[0];
    if (api) Object.assign(api, { status: 'stopped', color: 'stopped' });
    h.source().emit('state', next);

    expect(h.callsTo('process.stop')).toHaveLength(1);
    expect(text('log-toggle')).toBe('Iniciar');
  });

  it('holds a process still stopping, and lets a stop that gave up retry', async () => {
    const h = await startLinked();
    await openLogs(h);
    const next = state();
    const api = next.groups[0]?.commands[0];
    if (api) Object.assign(api, { status: 'stopping' });
    h.source().emit('state', next);
    expect(text('log-toggle')).toBe('Deteniendo…');
    expect(byId<HTMLButtonElement>('log-toggle').disabled).toBe(true);

    const stuck = state();
    const same = stuck.groups[0]?.commands[0];
    if (same)
      Object.assign(same, {
        status: 'stopping',
        lastError: 'child still alive after forced kill',
      });
    h.source().emit('state', stuck);
    h.answer('process.stop', { status: 200, body: { ok: true } });
    expect(text('log-toggle')).toBe('Forzar la detención');
    tapId('log-toggle');
    await settle();
    expect(h.callsTo('process.stop')).toHaveLength(1);
  });

  it('runs an action again from «Reiniciar»', async () => {
    const h = await startLinked();
    await openLogs(h);
    h.answer('logs', {
      status: 200,
      body: { id: 'act:g1:seed', seq: 0, lines: [] },
    });
    h.answer('actions.run', { status: 200, body: { ok: true } });
    select().value = 'act:g1:seed';
    select().dispatchEvent(new Event('change'));
    await settle();

    tapId('log-restart');
    await settle();

    expect(h.callsTo('actions.run')[0]?.body).toEqual({
      groupId: 'g1',
      actionId: 'seed',
    });
    expect(text('log-toggle')).toBe('Iniciar');
  });

  it('says so when the tail cannot be read', async () => {
    const h = await startLinked();
    h.answer('logs', new Error('offline'));

    tap(tabButton('logs'));
    await settle();

    expect(text('log-empty')).toBe('No se pudieron leer los logs.');
  });
});
