/**
 * Every element the logs window binds, resolved once.
 *
 * `byId` asserts the tag as it resolves and throws on a mismatch, which kills
 * the window: keeping all of them in one module means one place to read the
 * window's contract with its markup, and one file for
 * `tests/renderer-dom-contract.test.ts` to cross-check against `logs.html`.
 */
import { byId, requireElement } from '../dom.js';

export const crumbGroupEl = byId<HTMLElement>('crumb-group', HTMLElement);
export const crumbSepEl = byId<HTMLElement>('crumb-sep', HTMLElement);
export const crumbNameEl = byId<HTMLElement>('crumb-name', HTMLElement);
export const runPillEl = byId<HTMLElement>('run-pill', HTMLElement);
export const runPillTextEl = byId<HTMLElement>('run-pill-text', HTMLElement);
export const portPillEl = byId<HTMLElement>('port-pill', HTMLElement);
export const restartBtn = byId<HTMLButtonElement>('restart', HTMLButtonElement);
export const linesEl = byId<HTMLElement>('lines', HTMLElement);
export const activityEl = byId<HTMLElement>('activity', HTMLElement);
export const activityBarsEl = byId<HTMLElement>('activity-bars', HTMLElement);
export const activitySpanEl = byId<HTMLElement>('activity-span', HTMLElement);
export const findEl = byId<HTMLElement>('find', HTMLElement);
export const findFieldEl = byId<HTMLElement>('find-field', HTMLElement);
export const findInputEl = byId<HTMLInputElement>(
  'find-input',
  HTMLInputElement,
);
export const findCaseBtn = byId<HTMLButtonElement>(
  'find-case',
  HTMLButtonElement,
);
export const findWordBtn = byId<HTMLButtonElement>(
  'find-word',
  HTMLButtonElement,
);
export const findRegexBtn = byId<HTMLButtonElement>(
  'find-regex',
  HTMLButtonElement,
);
export const findOnlyBtn = byId<HTMLButtonElement>(
  'find-only',
  HTMLButtonElement,
);
export const findCountEl = byId<HTMLElement>('find-count', HTMLElement);
export const findPrevBtn = byId<HTMLButtonElement>(
  'find-prev',
  HTMLButtonElement,
);
export const findNextBtn = byId<HTMLButtonElement>(
  'find-next',
  HTMLButtonElement,
);
export const findCloseBtn = byId<HTMLButtonElement>(
  'find-close',
  HTMLButtonElement,
);
export const findTicksEl = byId<HTMLElement>('find-ticks', HTMLElement);
export const levelAllBtn = byId<HTMLButtonElement>(
  'level-all',
  HTMLButtonElement,
);
export const levelWarnChip = byId<HTMLButtonElement>(
  'level-warn',
  HTMLButtonElement,
);
export const levelErrorChip = byId<HTMLButtonElement>(
  'level-error',
  HTMLButtonElement,
);
export const levelWarnCountEl = byId<HTMLElement>(
  'level-warn-count',
  HTMLElement,
);
export const levelErrorCountEl = byId<HTMLElement>(
  'level-error-count',
  HTMLElement,
);
export const findToggleBtn = byId<HTMLButtonElement>(
  'find-toggle',
  HTMLButtonElement,
);
export const liveBtn = byId<HTMLButtonElement>('live', HTMLButtonElement);
export const liveTextEl = byId<HTMLElement>('live-text', HTMLElement);
export const moreBtn = byId<HTMLButtonElement>('more', HTMLButtonElement);
export const clearSelectionBtn = byId<HTMLButtonElement>(
  'clear-selection',
  HTMLButtonElement,
);
export const countsEl = byId<HTMLElement>('counts', HTMLElement);
export const statusEl = byId<HTMLElement>('status', HTMLElement);
export const wrapLinesEl = byId<HTMLInputElement>(
  'wrap-lines',
  HTMLInputElement,
);
export const timeModeBtn = byId<HTMLButtonElement>(
  'time-mode',
  HTMLButtonElement,
);
export const timeModeValueEl = byId<HTMLElement>(
  'time-mode-value',
  HTMLElement,
);
export const mainEl = requireElement<HTMLElement>('main', HTMLElement);
export const muteWarnEl = byId<HTMLInputElement>('mute-warn', HTMLInputElement);
export const muteErrEl = byId<HTMLInputElement>('mute-err', HTMLInputElement);
export const scrollBtn = byId<HTMLButtonElement>(
  'scroll-bottom',
  HTMLButtonElement,
);
export const runBtn = byId<HTMLButtonElement>('run-toggle', HTMLButtonElement);
export const shellEl = requireElement<HTMLElement>('.shell', HTMLElement);
export const sidebarEl = byId<HTMLElement>('sidebar', HTMLElement);
export const sideSplitterEl = byId<HTMLElement>('side-splitter', HTMLElement);
export const sideTreeEl = byId<HTMLElement>('side-tree', HTMLElement);
export const sideFilterEl = byId<HTMLInputElement>(
  'side-filter',
  HTMLInputElement,
);
export const sideFilterKeyEl = byId<HTMLElement>(
  'side-filter-key',
  HTMLElement,
);
export const toggleSidebarBtn = byId<HTMLButtonElement>(
  'toggle-sidebar',
  HTMLButtonElement,
);

export const silenceToggleBtn = byId<HTMLButtonElement>(
  'toggle-silenced',
  HTMLButtonElement,
);
export const silenceToggleCountEl = byId<HTMLElement>(
  'silence-toggle-count',
  HTMLElement,
);
export const popoverEl = byId<HTMLElement>('silence-popover', HTMLElement);
export const composerEl = byId<HTMLElement>('silence-composer', HTMLElement);
export const draftInputEl = byId<HTMLInputElement>(
  'silence-input',
  HTMLInputElement,
);
export const draftCountEl = byId<HTMLElement>('silence-count', HTMLElement);
export const draftRegexBtn = byId<HTMLButtonElement>(
  'silence-regex',
  HTMLButtonElement,
);
export const draftErrorEl = byId<HTMLElement>('silence-error', HTMLElement);
export const levelWarnBtn = byId<HTMLButtonElement>(
  'silence-level-warn',
  HTMLButtonElement,
);
export const levelErrBtn = byId<HTMLButtonElement>(
  'silence-level-error',
  HTMLButtonElement,
);
export const submitBtn = byId<HTMLButtonElement>(
  'silence-submit',
  HTMLButtonElement,
);
export const patternListEl = byId<HTMLUListElement>(
  'silence-rules',
  HTMLUListElement,
);
export const silencePreviewEl = byId<HTMLElement>(
  'silence-preview',
  HTMLElement,
);
export const silencePreviewTextEl = byId<HTMLElement>(
  'silence-preview-text',
  HTMLElement,
);

/** Write only when the content differs — keeps per-second updates flicker-free. */
export function setText(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}
export const terminalToggleBtn = byId<HTMLButtonElement>(
  'terminal-toggle',
  HTMLButtonElement,
);
export const terminalEl = byId<HTMLElement>('terminal', HTMLElement);
