// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  entry,
  mountLogsDom,
  scrolledIntoView,
  type LogsDom,
  type MountLogsOptions,
} from './helpers/logs-dom.js';
import type { LogEntry } from '../src/domain-types.js';
import type { LogSource } from '../src/ipc-contract.js';

/**
 * `renderer/logs/scope.ts` is the one way in for all three scopes — one
 * service, one group merged, everything merged — so the level pin, the buffer
 * reset and the sidebar highlight behave identically whichever control was
 * pressed. It also owns the load ticket that keeps a superseded snapshot from
 * being appended to a buffer it no longer owns.
 */
type ScopeModule = typeof import('../renderer/logs/scope.js');
type ElementsModule = typeof import('../renderer/logs/elements.js');
type ViewModule = typeof import('../renderer/logs/view.js');
type BufferModule = typeof import('../renderer/logs/buffer.js');

function snapshot(
  overrides: {
    lines?: LogEntry[];
    logLimit?: number;
    seq?: number;
    startedAt?: number | null;
    target?: unknown;
  } = {},
): unknown {
  return {
    target: overrides.target ?? {
      kind: 'command',
      group: { id: 'g1', name: 'Back' },
      target: {
        id: 'c1',
        name: 'api',
        silencedPatterns: { warn: [], error: [] },
      },
    },
    lines: overrides.lines ?? [],
    logLimit: overrides.logLimit ?? 5000,
    seq: overrides.seq ?? 0,
    commandState: { status: 'running', startedAt: overrides.startedAt ?? 100 },
  };
}

function merged(
  sources: LogSource[] = [],
  lines: LogEntry[] = [],
  seqs: Record<string, number> = {},
): unknown {
  return { groupName: 'Back', sources, lines, seqs };
}

function source(id: string, name = id): LogSource {
  return { id, name, groupId: 'g1', groupName: 'Back' };
}

/** A request the test answers by hand, in whatever order it likes. */
interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function answeredByHand(pending: Pending[]): () => Promise<unknown> {
  return () =>
    new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
    });
}

describe('renderer/logs/scope.ts', () => {
  let scope: ScopeModule;
  let elements: ElementsModule;
  let view: ViewModule;
  let buffer: BufferModule;
  let dom: LogsDom;

  async function open(options: MountLogsOptions = {}): Promise<void> {
    dom = mountLogsDom({
      search: options.search,
      api: {
        getLogs: () => Promise.resolve(snapshot()),
        getMergedLogs: () => Promise.resolve(merged()),
        ...(options.api ?? {}),
      },
    });
    scope = await import('../renderer/logs/scope.js');
    elements = await import('../renderer/logs/elements.js');
    view = await import('../renderer/logs/view.js');
    buffer = await import('../renderer/logs/buffer.js');
  }

  /** The sidebar rows `markMergedInSidebar` and `selectLog` repaint. */
  function buildSidebar(): void {
    elements.sideTreeEl.innerHTML = [
      '<button class="side-all"></button>',
      '<details class="side-group" data-group-id="g1">',
      '<div class="side-item" data-id="api"></div>',
      '<div class="side-item" data-id="web"></div>',
      '</details>',
      '<details class="side-group" data-group-id="g2"></details>',
    ].join('');
  }

  function activeItems(): string[] {
    return Array.from(
      elements.sideTreeEl.getElementsByClassName('side-item'),
    ).flatMap((row) =>
      row.classList.contains('active')
        ? [(row as HTMLElement).dataset.id ?? '']
        : [],
    );
  }

  function bufferedLines(): string[] {
    return buffer.buffer.entries.map((line) => line.line);
  }

  /** A live line from main, through the window's stream. */
  async function pushLive(
    id: string,
    line: string,
    seq: number,
  ): Promise<void> {
    const stream = await import('../renderer/logs/stream.js');
    stream.receivePush({ id, entry: entry(line, { seq }) });
  }

  function viewingGroups(): string[] {
    return Array.from(
      elements.sideTreeEl.getElementsByClassName('side-group'),
    ).flatMap((row) =>
      row.classList.contains('viewing')
        ? [(row as HTMLElement).dataset.groupId ?? '']
        : [],
    );
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    await open();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('openScope', () => {
    it('routes a single service through selectLog', async () => {
      await scope.openScope({ kind: 'single', processId: 'api' });
      expect(dom.argsFor('getLogs')).toEqual([['api']]);
      expect(view.view.processId).toBe('api');
    });

    it('routes a group through the merged read', async () => {
      await scope.openScope({ kind: 'group', groupId: 'g1' });
      expect(dom.argsFor('getMergedLogs')).toEqual([['g1']]);
      expect(view.view.mergedGroupId).toBe('g1');
      expect(view.view.mergedIsAll).toBe(false);
    });

    it('tells the terminal about a new scope before its snapshot loads', () => {
      const seen: (string | null)[] = [];
      view.installScopeHooks({ shown: () => seen.push(view.view.processId) });
      void scope.openScope({ kind: 'group', groupId: 'g1' });
      expect(seen).toEqual([null]);
      void scope.openScope({ kind: 'single', processId: 'api' });
      expect(seen).toEqual([null, 'api']);
    });

    it('routes "everything" through the same read with no group', async () => {
      await scope.openScope({ kind: 'all' });
      expect(dom.argsFor('getMergedLogs')).toEqual([[null]]);
      expect(view.view.mergedIsAll).toBe(true);
    });

    it('pins the levels the caller asked for, before anything is drawn', async () => {
      await scope.openScope({ kind: 'all' }, ['warn', 'error']);
      expect([...view.view.levelFilter]).toEqual(['warn', 'error']);
      expect(elements.levelAllBtn.getAttribute('aria-pressed')).toBe('false');
      expect(elements.levelWarnChip.getAttribute('aria-pressed')).toBe('true');
      expect(elements.levelErrorChip.getAttribute('aria-pressed')).toBe('true');
    });

    it('a scope opened without levels shows everything', async () => {
      await scope.openScope({ kind: 'all' }, ['warn']);
      await scope.openScope({ kind: 'all' });
      expect([...view.view.levelFilter]).toEqual([]);
      expect(elements.levelAllBtn.getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('selectLog', () => {
    it("adopts main's answer: the lines, the cap and the run it belongs to", async () => {
      await open({
        api: {
          getLogs: () =>
            Promise.resolve(
              snapshot({
                lines: [entry('uno'), entry('dos')],
                logLimit: 77,
                startedAt: 4242,
              }),
            ),
        },
      });
      await scope.selectLog('api');
      expect(buffer.buffer.entries.map((line) => line.line)).toEqual([
        'uno',
        'dos',
      ]);
      // Whatever main kept for it, not what the setting says now.
      expect(view.view.memoryCap).toBe(77);
      expect(view.view.watchedStartedAt).toBe(4242);
    });

    it('names what is on screen from the resolved target', async () => {
      await scope.selectLog('api');
      expect(view.view.displayName).toBe('api');
      expect(view.view.groupName).toBe('Back');
      expect(view.view.currentGroupId).toBe('g1');
      expect(view.view.currentCommandId).toBe('c1');
    });

    it('falls back to the raw id when main cannot resolve the target', async () => {
      await open({
        api: {
          getLogs: () =>
            Promise.resolve(
              snapshot({
                target: { kind: 'unknown', group: null, target: { name: '?' } },
              }),
            ),
        },
      });
      await scope.selectLog('g1:huérfano');
      expect(view.view.displayName).toBe('g1:huérfano');
      expect(view.view.groupName).toBe('');
    });

    it('leaves the silence ids unset for a target that is not a command', async () => {
      await open({
        api: {
          getLogs: () =>
            Promise.resolve(
              snapshot({
                target: {
                  kind: 'action',
                  group: { id: 'g1', name: 'Back' },
                  target: { id: 'a1', name: 'deploy' },
                },
              }),
            ),
        },
      });
      await scope.selectLog('g1:a1');
      expect(view.view.displayName).toBe('deploy');
      expect(view.view.currentCommandId).toBeNull();
    });

    it('drops whatever the merged view was holding', async () => {
      await scope.openScope({ kind: 'all' });
      await scope.selectLog('api');
      expect(view.view.groupSources).toBeNull();
      expect(view.view.mergedGroupId).toBeNull();
      expect(view.view.mergedIsAll).toBe(false);
    });

    it('pre-fills the search box when the entry point carried one', async () => {
      await scope.selectLog('api', 'fallo');
      expect(elements.findInputEl.value).toBe('fallo');
      // A filter that came with the entry point hides what does not match.
      expect(view.view.filterRe?.source).toBe('fallo');
    });

    it('clears a stale search box when the entry point carried only a level', async () => {
      // A severity entry point pins the chip; a leftover text filter would
      // hide the very entries the counter stands for.
      elements.findInputEl.value = 'viejo';
      await scope.selectLog('api', undefined, 'warn');
      expect(elements.findInputEl.value).toBe('');
      expect([...view.view.levelFilter]).toEqual(['warn']);
    });

    it('keeps whatever is on screen for a plain switch', async () => {
      const find = await import('../renderer/logs/find.js');
      find.filterBy('mío');
      await scope.selectLog('api');
      expect(elements.findInputEl.value).toBe('mío');
      expect(view.view.filterRe?.source).toBe('mío');
    });

    it('marks the row it opened, and only that one', async () => {
      buildSidebar();
      await scope.selectLog('api');
      expect(activeItems()).toEqual(['api']);
      await scope.selectLog('web');
      expect(activeItems()).toEqual(['web']);
    });

    describe('bringing the opened row into view', () => {
      /** Two groups with headers; `g2` folded shut, as a user may leave it. */
      function buildFoldedSidebar(): void {
        elements.sideTreeEl.innerHTML = [
          '<details class="side-group" data-group-id="g1" open>',
          '<summary>Back</summary>',
          '<div class="side-item" data-id="api"></div>',
          '</details>',
          '<details class="side-group" data-group-id="g2">',
          '<summary>Front</summary>',
          '<div class="side-item" data-id="web"></div>',
          '</details>',
        ].join('');
      }

      function row(id: string): Element | null {
        return elements.sideTreeEl.querySelector(`[data-id="${id}"]`);
      }

      function header(groupId: string): Element | null {
        return elements.sideTreeEl.querySelector(
          `[data-group-id="${groupId}"] > summary`,
        );
      }

      it('scrolls the sidebar to the service a link opened, and its group header', async () => {
        buildFoldedSidebar();
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.selectLog('api');
        expect(spy.mock.contexts).toEqual([header('g1'), row('api')]);
        // `nearest`: a row already on screen must not make the tree jump.
        expect(spy.mock.calls).toEqual([
          [{ block: 'nearest' }],
          [{ block: 'nearest' }],
        ]);
      });

      it('unfolds a collapsed group before scrolling to its service', async () => {
        buildFoldedSidebar();
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.selectLog('web');
        const group = elements.sideTreeEl.querySelector<HTMLDetailsElement>(
          '[data-group-id="g2"]',
        );
        expect(group?.open).toBe(true);
        expect(spy.mock.contexts.at(-1)).toBe(row('web'));
      });

      it('opens the «+ N parados» fold a stopped service is hidden behind', async () => {
        elements.sideTreeEl.innerHTML = [
          '<details class="side-group" data-group-id="g1" open>',
          '<summary>Back</summary>',
          '<div class="side-items">',
          '<div class="side-item" data-id="api"></div>',
          '<button class="s-fold" type="button">+ 1 parados</button>',
          '<div class="side-item folded" data-id="web"></div>',
          '</div>',
          '</details>',
        ].join('');
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.selectLog('web');
        expect(row('web')?.classList.contains('folded')).toBe(false);
        expect(
          elements.sideTreeEl.querySelector<HTMLElement>('.s-fold')?.hidden,
        ).toBe(true);
        // Remembered, so the next repaint does not fold it straight back.
        expect(localStorage.getItem('devbar.logs.stopped.g1')).toBe('open');
        expect(spy.mock.contexts.at(-1)).toBe(row('web'));
      });

      it('follows a new target into view in a window that was already open', async () => {
        buildFoldedSidebar();
        await scope.selectLog('api');
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.selectLog('web');
        expect(spy.mock.contexts).toEqual([header('g2'), row('web')]);
      });

      it('scrolls to the group header when a link opened a whole group', async () => {
        buildFoldedSidebar();
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.openScope({ kind: 'group', groupId: 'g2' });
        expect(spy.mock.contexts).toEqual([header('g2')]);
        expect(spy).toHaveBeenCalledWith({ block: 'nearest' });
        // The header is visible folded; the merged view does not unfold it.
        const group = elements.sideTreeEl.querySelector<HTMLDetailsElement>(
          '[data-group-id="g2"]',
        );
        expect(group?.open).toBe(false);
      });

      it('scrolls nothing in a detached window, which has no sidebar', async () => {
        await open({ search: '?detached=1' });
        buildFoldedSidebar();
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
        await scope.selectLog('web');
        expect(spy).not.toHaveBeenCalled();
      });
    });

    it('leaves the sidebar alone in a detached window, which has none', async () => {
      await open({ search: '?detached=1' });
      buildSidebar();
      await scope.selectLog('api');
      expect(activeItems()).toEqual([]);
    });

    it('drops the answer of a load a newer one superseded', async () => {
      const answers: ((value: unknown) => void)[] = [];
      await open({
        api: {
          getLogs: (id: string) =>
            new Promise((resolve) => {
              answers.push(() =>
                resolve(snapshot({ lines: [entry(`de ${id}`)] })),
              );
            }),
        },
      });
      const first = scope.selectLog('api');
      const second = scope.selectLog('web');
      answers[1]?.(undefined); // the newer one answers first
      answers[0]?.(undefined); // the older one arrives late
      await Promise.all([first, second]);
      expect(buffer.buffer.entries.map((line) => line.line)).toEqual([
        'de web',
      ]);
    });
  });

  describe('a merged scope', () => {
    it('drops the answer of a merged load a newer one superseded', async () => {
      // Identity alone cannot detect a lost race here: two overlapping loads
      // of the SAME scope would both pass an identity check and each append
      // its own snapshot.
      const answers: ((value: unknown) => void)[] = [];
      await open({
        api: {
          getMergedLogs: (groupId: string | null) =>
            new Promise((resolve) => {
              answers.push(() =>
                resolve(merged([], [entry(`de ${groupId ?? 'todo'}`)])),
              );
            }),
        },
      });
      const first = scope.openScope({ kind: 'group', groupId: 'g1' });
      const second = scope.openScope({ kind: 'all' });
      answers[1]?.(undefined); // the newer one answers first
      answers[0]?.(undefined); // the older one arrives late
      await Promise.all([first, second]);
      expect(buffer.buffer.entries.map((line) => line.line)).toEqual([
        'de todo',
      ]);
      expect(document.title).toBe('Telemetría');
    });

    it('names the group it merged, and titles the window after it', async () => {
      await scope.openScope({ kind: 'group', groupId: 'g1' });
      expect(elements.crumbNameEl.textContent).toBe('Back');
      expect(document.title).toBe('Logs — Back · todos');
    });

    it('calls the everything view what it is', async () => {
      await scope.openScope({ kind: 'all' });
      expect(elements.crumbNameEl.textContent).toBe('Todo');
      expect(document.title).toBe('Telemetría');
    });

    it('keeps the sources so a row can name where it came from', async () => {
      await open({
        api: {
          getMergedLogs: () =>
            Promise.resolve(merged([source('api', 'Api')], [entry('hola')])),
        },
      });
      await scope.openScope({ kind: 'all' });
      expect(view.view.groupSources?.get('api')?.name).toBe('Api');
    });

    it('puts away the controls that only mean something for one service', async () => {
      elements.runPillEl.hidden = false;
      elements.runBtn.hidden = false;
      await scope.openScope({ kind: 'all' });
      expect(elements.runPillEl.hidden).toBe(true);
      expect(elements.runBtn.hidden).toBe(true);
      expect(elements.restartBtn.hidden).toBe(true);
      expect(view.view.currentCommandId).toBeNull();
      expect(elements.popoverEl.hidden).toBe(true);
    });

    it('caps a merged snapshot globally, since no single run owns it', async () => {
      view.view.globalRetention = 1234;
      await scope.openScope({ kind: 'all' });
      expect(view.view.memoryCap).toBe(1234);
    });

    it('marks the group it is showing, and unmarks the services', async () => {
      buildSidebar();
      await scope.selectLog('api');
      await scope.openScope({ kind: 'group', groupId: 'g1' });
      expect(activeItems()).toEqual([]);
      expect(viewingGroups()).toEqual(['g1']);
    });

    it('marks the root row for the everything view', async () => {
      buildSidebar();
      await scope.openScope({ kind: 'all' });
      const all = elements.sideTreeEl.getElementsByClassName('side-all')[0];
      expect(all?.classList.contains('active')).toBe(true);
      expect(viewingGroups()).toEqual([]);
    });
  });

  describe('a reload of the scope already on screen', () => {
    it('replays what the load it replaced was holding when it fails', async () => {
      const pending: Pending[] = [];
      await open({ api: { getLogs: answeredByHand(pending) } });
      const first = scope.selectLog('api');
      await pushLive('api', 'mientras', 7); // held for the first load
      const second = scope.selectLog('api');
      pending[1]?.reject(new Error('sin respuesta'));
      await expect(second).rejects.toThrow('sin respuesta');
      pending[0]?.resolve(snapshot()); // superseded: its answer is dropped
      await first;
      expect(bufferedLines()).toEqual(['mientras']);
    });

    it('replays it for a merged scope too', async () => {
      const pending: Pending[] = [];
      await open({ api: { getMergedLogs: answeredByHand(pending) } });
      const opening = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[0]?.resolve(merged([source('api')]));
      await opening;
      const first = scope.openScope({ kind: 'group', groupId: 'g1' });
      await pushLive('api', 'mientras', 7);
      const second = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[2]?.reject(new Error('sin respuesta'));
      await expect(second).rejects.toThrow('sin respuesta');
      pending[1]?.resolve(merged([source('api')]));
      await first;
      expect(bufferedLines()).toEqual(['mientras']);
    });

    it('keeps a merged scope live before its first snapshot ever landed', async () => {
      // No merged snapshot has named the group's services yet: its lines must
      // still show — the held one and the live ones after the failure — and
      // a line of the service the window showed before must stay out.
      const pending: Pending[] = [];
      await open({
        api: {
          getMergedLogs: answeredByHand(pending),
          getMergedSources: () => Promise.resolve([source('api')]),
        },
      });
      await scope.selectLog('db'); // a service of another group
      const first = scope.openScope({ kind: 'group', groupId: 'g1' });
      await pushLive('db', 'del anterior', 6); // main still on the old scope
      await pushLive('api', 'mientras', 7);
      const second = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[1]?.reject(new Error('sin respuesta'));
      await expect(second).rejects.toThrow('sin respuesta');
      await pushLive('api', 'después', 8);
      await pushLive('db', 'ajena', 9);
      pending[0]?.resolve(merged([source('api')])); // superseded: dropped
      await first;
      await vi.advanceTimersByTimeAsync(0);
      expect(bufferedLines()).toEqual(['mientras', 'después']);
    });

    /**
     * A failed load of group g1 replays its line, but no snapshot has named
     * the service yet: the line waits on a source lookup. Every lookup waits
     * for the test to answer the returned function, then names `api`.
     */
    async function lineWaitingOnLookup(
      pending: Pending[],
    ): Promise<() => void> {
      let answer: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await open({
        api: {
          getMergedLogs: answeredByHand(pending),
          getMergedSources: () => answered.then(() => [source('api')]),
        },
      });
      const first = scope.openScope({ kind: 'group', groupId: 'g1' });
      await pushLive('api', 'mientras', 7);
      pending[0]?.reject(new Error('sin respuesta'));
      await expect(first).rejects.toThrow('sin respuesta');
      expect(dom.argsFor('getMergedSources')).toEqual([['g1']]);
      return answer;
    }

    it('keeps a line waiting on a source lookup when the reload fails too', async () => {
      // The reload outdates the lookup's ticket: it must take the line over,
      // and its own failure hand it back to the live path.
      const pending: Pending[] = [];
      const answerLookups = await lineWaitingOnLookup(pending);
      const second = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[1]?.reject(new Error('sin respuesta'));
      await expect(second).rejects.toThrow('sin respuesta');
      answerLookups();
      await vi.advanceTimersByTimeAsync(0);
      expect(bufferedLines()).toEqual(['mientras']);
      expect(view.view.groupSources?.has('api')).toBe(true);
    });

    it('shows a line waiting on a source lookup once when the reload lands', async () => {
      // The snapshot carries it already: the lookup answering afterwards
      // must not add it a second time.
      const pending: Pending[] = [];
      const answerLookups = await lineWaitingOnLookup(pending);
      const second = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[1]?.resolve(
        merged([source('api')], [entry('mientras', { seq: 7 })], { api: 7 }),
      );
      await second;
      answerLookups();
      await vi.advanceTimersByTimeAsync(0);
      expect(bufferedLines()).toEqual(['mientras']);
    });

    it('a switch drops a line waiting on a source lookup, and its answer', async () => {
      // The lookup was for the group that left the screen: neither its line
      // nor the services it names may reach the scope that replaced it.
      const pending: Pending[] = [];
      const answerLookups = await lineWaitingOnLookup(pending);
      const second = scope.openScope({ kind: 'group', groupId: 'g2' });
      pending[1]?.resolve(merged([source('db')]));
      await second;
      answerLookups();
      await vi.advanceTimersByTimeAsync(0);
      expect(bufferedLines()).toEqual([]);
      expect([...(view.view.groupSources?.keys() ?? [])]).toEqual(['db']);
    });

    it('a switch to another scope starts empty, failed or not', async () => {
      // The everything view would know the source, so a line inherited from
      // the group's load would show: only a reload may take them over.
      const pending: Pending[] = [];
      await open({ api: { getMergedLogs: answeredByHand(pending) } });
      const opening = scope.openScope({ kind: 'group', groupId: 'g1' });
      pending[0]?.resolve(merged([source('api')]));
      await opening;
      const first = scope.openScope({ kind: 'group', groupId: 'g1' });
      await pushLive('api', 'del grupo', 7);
      const second = scope.openScope({ kind: 'all' });
      pending[2]?.reject(new Error('sin respuesta'));
      await expect(second).rejects.toThrow('sin respuesta');
      pending[1]?.resolve(merged([source('api')]));
      await first;
      expect(bufferedLines()).toEqual([]);
    });
  });

  describe('jumpToLine', () => {
    it('lands on the same line in that service and stops following the tail', async () => {
      await open({
        api: {
          getLogs: () =>
            Promise.resolve(
              snapshot({
                lines: [
                  entry('antes', { ts: 1 }),
                  entry('la buscada', { ts: 2 }),
                ],
              }),
            ),
        },
      });
      await scope.jumpToLine('api', 2);
      expect(view.view.live.following).toBe(false);
      expect((scrolledIntoView[0] as HTMLElement).dataset.line).toBe(
        'la buscada',
      );
    });

    it('does nothing more than the switch when the line is no longer held', async () => {
      await scope.jumpToLine('api', 999);
      expect(view.view.processId).toBe('api');
      expect(scrolledIntoView).toEqual([]);
    });
  });

  describe('syncWatched', () => {
    function listWatched(overrides: {
      startedAt?: number | null;
      logLimit?: number;
    }): void {
      view.view.sideData = [
        {
          groupId: 'g1',
          groupName: 'Back',
          groupIcon: 'folder',
          groupIconColor: null,
          items: [
            {
              id: 'api',
              type: 'command',
              name: 'api',
              icon: null,
              iconColor: null,
              lineCount: 0,
              status: 'running',
              warnCount: 0,
              errorCount: 0,
              startedAt: overrides.startedAt ?? 100,
              lastFinishedAt: null,
              lastError: null,
              logLimit: overrides.logLimit ?? 5000,
            },
          ],
        },
      ];
    }

    it('does nothing while a merged scope is on screen', () => {
      view.view.processId = null;
      listWatched({});
      scope.syncWatched();
      expect(dom.argsFor('getLogs')).toEqual([]);
    });

    it('does nothing for a service main no longer lists', () => {
      view.view.processId = 'se-fue';
      listWatched({});
      scope.syncWatched();
      expect(dom.argsFor('getLogs')).toEqual([]);
    });

    it('reloads the buffer when the watched process restarted', async () => {
      await scope.selectLog('api'); // startedAt 100
      listWatched({ startedAt: 999 });
      scope.syncWatched();
      await vi.advanceTimersByTimeAsync(0);
      expect(dom.argsFor('getLogs')).toEqual([['api'], ['api']]);
    });

    it('follows a retention change without reloading anything', async () => {
      await scope.selectLog('api');
      listWatched({ logLimit: 42 });
      scope.syncWatched();
      expect(view.view.memoryCap).toBe(42);
      expect(dom.argsFor('getLogs')).toEqual([['api']]);
    });

    it('drops the lines main has already forgotten when the cap shrinks', async () => {
      await open({
        api: {
          getLogs: () =>
            Promise.resolve(
              snapshot({
                lines: Array.from({ length: 400 }, (_, i) =>
                  entry(`line ${i}`, { ts: i }),
                ),
              }),
            ),
        },
      });
      await scope.selectLog('api');
      listWatched({ logLimit: 10 });
      scope.syncWatched();
      // Otherwise the viewer offers lines to the filter and to copy that the
      // process buffer behind it has already dropped.
      expect(buffer.buffer.entries).toHaveLength(10);
    });

    it('keeps the lines that arrived after main read its buffer', async () => {
      // Everything at or below the snapshot's own sequence is already in it:
      // the finished run's lines, and the '▶ start' of the new one.
      await open({
        api: { getLogs: () => Promise.resolve(snapshot({ seq: 5 })) },
      });
      const status = await import('../renderer/logs/status.js');
      await scope.selectLog('api');
      view.view.live = { following: false, cause: 'manual', unseen: 0 };
      status.queueWhilePaused(entry('de la corrida vieja', { seq: 1 }));
      status.queueWhilePaused(entry('de la nueva', { seq: 9 }));
      listWatched({ startedAt: 999 });
      scope.syncWatched();
      await vi.advanceTimersByTimeAsync(0);
      expect(status.pendingQueue.map((held) => held.line)).toEqual([
        'de la nueva',
      ]);
    });

    it('abandons a reload whose target left the screen while it was in flight', async () => {
      const answers: ((value: unknown) => void)[] = [];
      await open({
        api: {
          getLogs: () =>
            new Promise((resolve) => {
              const nth = answers.length;
              answers.push(() =>
                resolve(
                  snapshot({ lines: nth === 0 ? [] : [entry('recargada')] }),
                ),
              );
            }),
        },
      });
      const opening = scope.selectLog('api');
      answers[0]?.(undefined);
      await opening;
      view.view.sideData = [];
      listWatched({ startedAt: 999 });
      scope.syncWatched();
      view.view.processId = 'otro'; // the view moved on mid-reload
      answers[1]?.(undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(buffer.buffer.entries).toEqual([]);
    });

    describe('two reloads for one restart', () => {
      const pending: Pending[] = [];

      /** Opens run 1, restarts it, and starts a second reload over the first. */
      async function restartTwice(): Promise<void> {
        pending.length = 0;
        await open({ api: { getLogs: answeredByHand(pending) } });
        const opening = scope.selectLog('api');
        pending[0]?.resolve(
          snapshot({ seq: 3, lines: [entry('de la vieja', { seq: 3 })] }),
        );
        await opening;
        listWatched({ startedAt: 999 });
        scope.syncWatched();
        await pushLive('api', 'última de la vieja', 4);
        await pushLive('api', '▶ start', 5);
        scope.syncWatched(); // a sidebar refresh before the first one answered
      }

      it('drops the old run held by the first: main kept counting past it', async () => {
        // start() empties main's buffer, so the snapshot does not carry the
        // old run's last line; its seq still covers it, so it stays gone.
        await restartTwice();
        await pushLive('api', 'tras la lectura', 7);
        pending[2]?.resolve(
          snapshot({
            seq: 6,
            startedAt: 999,
            lines: [entry('▶ start', { seq: 5 }), entry('arrancó', { seq: 6 })],
          }),
        );
        pending[1]?.resolve(snapshot({ seq: 5, startedAt: 999 }));
        await vi.advanceTimersByTimeAsync(0);
        expect(bufferedLines()).toEqual([
          '▶ start',
          'arrancó',
          'tras la lectura',
        ]);
      });

      it('replays what the first held when the second fails', async () => {
        await restartTwice();
        pending[2]?.reject(new Error('sin respuesta'));
        pending[1]?.resolve(snapshot({ seq: 5, startedAt: 999 }));
        await vi.advanceTimersByTimeAsync(0);
        expect(bufferedLines()).toEqual([
          'de la vieja',
          'última de la vieja',
          '▶ start',
        ]);
        expect(view.view.watchedStartedAt).toBe(100); // the next refresh retries
      });
    });
  });
});
