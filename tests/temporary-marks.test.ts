// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { TemporaryMark } from '../src/ipc-contract/mcp-api.js';
import { paintTemporary, watchTemporary } from '../renderer/temporary-marks.js';

const mark = (overrides: Partial<TemporaryMark>): TemporaryMark => ({
  kind: 'command',
  groupId: 'g1',
  id: 'c1',
  client: 'Claude Code',
  until: 'session_ends',
  ...overrides,
});

/** The tray's and the config window's rows, as their builders draw them. */
function surfaces(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="group-wrapper" data-group-id="g1">
      <div class="cmd-sub-row" data-kind="command" data-id="c1"></div>
      <div class="cmd-sub-row" data-kind="command" data-id="c2"></div>
      <button class="action-chip" data-kind="action" data-id="a1" title="Build"></button>
    </div>
    <div class="nav-card" data-id="g1"></div>
    <div class="sub-item-list" data-kind="command" data-group-id="g1">
      <div class="sub-item-row" data-id="c1"></div>
    </div>
    <div class="sub-item-list" data-kind="prescript" data-group-id="g1">
      <div class="sub-item-row" data-id="c1"></div>
    </div>
    <div class="tray-wf-row" data-workflow-id="w1"></div>
    <div class="wf-row" data-id="w1"></div>`;
  document.body.append(root);
  return root;
}

const marked = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('.is-temporary')].map(
    (el) =>
      `${el.className.split(' ')[0] ?? ''}:${(el as HTMLElement).dataset.id ?? (el as HTMLElement).dataset.groupId ?? (el as HTMLElement).dataset.workflowId ?? ''}`,
  );

describe('renderer/temporary-marks.ts', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('marks exactly the items an assistant made temporary, in both windows', () => {
    const root = surfaces();
    paintTemporary(root, [
      mark({}),
      mark({ kind: 'workflow', groupId: null, id: 'w1' }),
    ]);
    expect(marked(root)).toEqual([
      'cmd-sub-row:c1',
      'sub-item-row:c1',
      'tray-wf-row:w1',
      'wf-row:w1',
    ]);
  });

  it('marks a temporary group as a whole', () => {
    const root = surfaces();
    paintTemporary(root, [mark({ kind: 'group', id: 'g1' })]);
    expect(marked(root)).toEqual(['group-wrapper:g1', 'nav-card:g1']);
  });

  it('explains the mark to everyone, without replacing an own tooltip', () => {
    const root = surfaces();
    paintTemporary(root, [mark({}), mark({ kind: 'action', id: 'a1' })]);
    const row = root.querySelector<HTMLElement>('.cmd-sub-row[data-id="c1"]');
    const text =
      'Temporal: lo creó «Claude Code» y se borrará al terminar su sesión';
    expect(row?.getAttribute('aria-description')).toBe(text);
    expect(row?.dataset.tip).toBe(text);
    const chip = root.querySelector<HTMLElement>('.action-chip');
    expect(chip?.getAttribute('aria-description')).toBe(text);
    expect(chip?.title).toBe('Build');
    expect(chip?.dataset.tip).toBeUndefined();
  });

  it.each<[string, Partial<TemporaryMark>, string]>([
    ['DevBar closes', { until: 'devbar_closes' }, 'al cerrar DevBar'],
    ['its session ends', { until: 'session_ends' }, 'al terminar su sesión'],
    ['it runs', { until: 'after_run' }, 'después de ejecutarse'],
    [
      'minutes after a run',
      { until: 'after_run', seconds: 600 },
      '10 min después de ejecutarse',
    ],
    [
      'hours after a run',
      { until: 'after_run', seconds: 7200 },
      '2 h después de ejecutarse',
    ],
    [
      'a day after a run',
      { until: 'after_run', seconds: 86_400 },
      '1 día después de ejecutarse',
    ],
    [
      'days after a run',
      { until: 'after_run', seconds: 3 * 86_400 },
      '3 días después de ejecutarse',
    ],
    [
      'seconds after a run',
      { until: 'after_run', seconds: 90 },
      '90 s después de ejecutarse',
    ],
    [
      'its deadline',
      { until: 'after_time', dueAt: new Date(2026, 11, 3, 14, 5).getTime() },
      'el 3 dic 2026, 14:05',
    ],
    [
      'the countdown after its last run',
      {
        until: 'after_run',
        seconds: 600,
        dueAt: new Date(2026, 0, 9, 8, 30).getTime(),
      },
      'el 9 ene 2026, 8:30',
    ],
    [
      'a temporary workflow still runs it',
      { until: 'session_ends', deferred: true },
      'con el workflow temporal que lo usa',
    ],
  ])('says when it goes (%s)', (_when, lifetime, words) => {
    const root = surfaces();
    paintTemporary(root, [mark(lifetime)]);
    const row = root.querySelector<HTMLElement>('.cmd-sub-row[data-id="c1"]');
    expect(row?.getAttribute('aria-description')).toBe(
      `Temporal: lo creó «Claude Code» y se borrará ${words}`,
    );
  });

  it('takes the mark away once it is no longer temporary', () => {
    const root = surfaces();
    paintTemporary(root, [mark({})]);
    paintTemporary(root, []);
    const row = root.querySelector<HTMLElement>('.cmd-sub-row[data-id="c1"]');
    expect(marked(root)).toEqual([]);
    expect(row?.hasAttribute('aria-description')).toBe(false);
    expect(row?.dataset.tip).toBeUndefined();
  });

  it('marks rows drawn again after it painted, and follows what main pushes', async () => {
    let push: (marks: TemporaryMark[]) => void = () => undefined;
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        getMcpTemporary: () => Promise.resolve([mark({})]),
        onMcpTemporary: (cb: (marks: TemporaryMark[]) => void) => {
          push = cb;
          return () => undefined;
        },
      },
    });
    const root = surfaces();
    watchTemporary(root);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    expect(marked(root)).toContain('cmd-sub-row:c1');
    // The tray rebuilds its rows on every state push.
    const group = root.querySelector('.group-wrapper');
    group?.replaceChildren(
      Object.assign(document.createElement('div'), {
        className: 'cmd-sub-row',
        innerHTML: '',
      }),
    );
    const fresh = group?.firstElementChild as HTMLElement;
    fresh.dataset.kind = 'command';
    fresh.dataset.id = 'c1';
    await settle();
    expect(fresh.classList.contains('is-temporary')).toBe(true);
    push([]);
    await settle();
    expect(marked(root)).toEqual([]);
  });
});
