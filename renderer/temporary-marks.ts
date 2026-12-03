import { latestWins } from './latest-wins.js';
import type { TemporaryMark } from '../src/ipc-contract/mcp-api.js';

/**
 * What assistants created as temporary (MCP) is marked wherever it is drawn:
 * a dotted outline, a description for screen readers and, unless the
 * element has its own, a tooltip — both saying who created it and when
 * DevBar removes it. Rows are rebuilt all the time (the tray's
 * several times a second), so the marks are painted again after every
 * change under the watched root.
 */

const MARKED = 'is-temporary';

const quoted = (value: string): string => value.replace(/["\\]/g, '\\$&');

/** Where a mark's item is drawn: the tray and the config window. */
function selectorsFor(mark: TemporaryMark): string {
  const id = quoted(mark.id);
  const group = quoted(mark.groupId ?? '');
  if (mark.kind === 'group')
    return `.group-wrapper[data-group-id="${group}"], .nav-card[data-id="${group}"]`;
  if (mark.kind === 'workflow')
    return `.tray-wf-row[data-workflow-id="${id}"], .wf-row[data-id="${id}"]`;
  return `.group-wrapper[data-group-id="${group}"] [data-kind="${mark.kind}"][data-id="${id}"], .sub-item-list[data-kind="${mark.kind}"][data-group-id="${group}"] [data-id="${id}"]`;
}

const DATE = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const UNITS: readonly [number, string, string][] = [
  [86_400, 'día', 'días'],
  [3600, 'h', 'h'],
  [60, 'min', 'min'],
];

/** The largest unit that counts it exactly: «3 días», «2 h», «10 min». */
function span(seconds: number): string {
  for (const [size, one, many] of UNITS) {
    if (seconds % size !== 0) continue;
    const count = seconds / size;
    return `${count} ${count === 1 ? one : many}`;
  }
  return `${seconds} s`;
}

/** When it goes, in the user's words: a pending deadline as a date. */
function when(mark: TemporaryMark): string {
  if (mark.deferred) return 'con el workflow temporal que lo usa';
  if (mark.dueAt !== undefined) return `el ${DATE.format(mark.dueAt)}`;
  if (mark.until === 'devbar_closes') return 'al cerrar DevBar';
  if (mark.until === 'session_ends') return 'al terminar su sesión';
  if (mark.until === 'after_time') return 'al vencer su plazo';
  return mark.seconds
    ? `${span(mark.seconds)} después de ejecutarse`
    : 'después de ejecutarse';
}

const description = (mark: TemporaryMark): string =>
  `Temporal: lo creó «${mark.client}» y se borrará ${when(mark)}`;

function unmark(el: HTMLElement): void {
  el.classList.remove(MARKED);
  el.removeAttribute('aria-description');
  if (el.dataset.temporaryTip === undefined) return;
  delete el.dataset.temporaryTip;
  delete el.dataset.tip;
}

function mark(el: HTMLElement, text: string): void {
  el.classList.add(MARKED);
  el.setAttribute('aria-description', text);
  // An own tooltip wins: only one this module set is replaced.
  const ownTip =
    el.hasAttribute('title') ||
    (el.dataset.tip !== undefined && el.dataset.temporaryTip === undefined);
  if (ownTip) return;
  el.dataset.tip = text;
  el.dataset.temporaryTip = '';
}

export function paintTemporary(
  root: ParentNode,
  marks: readonly TemporaryMark[],
): void {
  const wanted = new Map<HTMLElement, string>();
  for (const item of marks)
    for (const el of root.querySelectorAll<HTMLElement>(selectorsFor(item)))
      wanted.set(el, description(item));
  for (const el of root.querySelectorAll<HTMLElement>(`.${MARKED}`))
    if (!wanted.has(el)) unmark(el);
  for (const [el, text] of wanted) mark(el, text);
}

/** Keeps `root` marked: at start, on every push, after every redraw. */
export function watchTemporary(root: HTMLElement = document.body): void {
  let marks: TemporaryMark[] = [];
  let queued = false;
  const repaint = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      paintTemporary(root, marks);
    });
  };
  // Only nodes coming and going: the marks' own attributes never wake it.
  new MutationObserver(repaint).observe(root, {
    childList: true,
    subtree: true,
  });
  const pushed = latestWins();
  const initial = pushed.claim();
  window.api
    .getMcpTemporary()
    .then((current) => {
      if (!initial()) return;
      marks = current;
      repaint();
    })
    .catch(() => {});
  window.api.onMcpTemporary((current) => {
    pushed.invalidate();
    marks = current;
    repaint();
  });
}
