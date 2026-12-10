/**
 * Picking lines out of the log, and getting them onto the clipboard.
 *
 * The selection itself is keyed by entry (see `buffer.ts`) so trimming the
 * buffer or re-filtering can never leave it pointing at rows that are gone;
 * this module is the part you touch — clicks, shift/ctrl ranges, ⌘A, ⌘C, Esc.
 */
import { lineViewHidden, typedInTerminal } from './terminal-focus.js';
import { closestElement } from '../dom.js';
import { icon } from '../icon.js';
import { applySelection, selectModeFor } from '../line-selection.js';
import {
  buffer,
  commitSelection,
  entriesToText,
  selectionAsPositions,
} from './buffer.js';
import { repaintSelection, reportSelection } from './status.js';
import { updateScrollButton } from './pane.js';
import { clearSelectionBtn, linesEl, mainEl, statusEl } from './elements.js';

function clearSelection(): void {
  buffer.selected.clear();
  buffer.anchorEntry = null;
  repaintSelection();
  updateScrollButton(); // following may resume now
}

function selectAllVisible(): void {
  buffer.selected.clear();
  for (const index of buffer.visible) buffer.selected.add(index);
  buffer.anchorEntry = buffer.visible[0] ?? null;
  repaintSelection();
}

async function copyEntries(indices: readonly number[]): Promise<void> {
  try {
    await navigator.clipboard.writeText(entriesToText(indices));
    statusEl.replaceChildren('Copiado ', icon('check'), ` (${indices.length})`);
    setTimeout(reportSelection, 1500);
  } catch (err) {
    statusEl.textContent = 'Error al copiar';
  }
}

// Shift-click would otherwise extend the browser's text selection instead.
linesEl.addEventListener('mousedown', (ev) => {
  if (ev.shiftKey) ev.preventDefault();
});

linesEl.addEventListener('click', (ev) => {
  // A drag that selected text is a text selection, not a row click.
  if (!window.getSelection()?.isCollapsed) return;
  const row = closestElement(ev.target, '.line');
  if (!row) return;
  const entryIndex = Number(row.dataset.eidx);
  const pos = buffer.visible.indexOf(entryIndex);
  if (pos < 0) return;
  commitSelection(
    applySelection(selectionAsPositions(), pos, selectModeFor(ev)),
  );
  repaintSelection();
});

// Clicking the empty space under the last line drops the selection.
mainEl.addEventListener('click', (ev) => {
  if (!closestElement(ev.target, '.line')) clearSelection();
});

/**
 * With a selection, copy just that; with none, everything the filter leaves —
 * the whole filtered buffer, not merely the drawn window. The «⋯» menu's
 * «Copiar» runs this.
 */
export function copyPicked(): void {
  const picked = [...buffer.selected].sort((a, b) => a - b);
  void copyEntries(picked.length ? picked : buffer.visible);
}

// A stray click is easy to make and the selection pauses following, so the
// footer offers an explicit way out next to the count (Esc does the same).
clearSelectionBtn.addEventListener('click', clearSelection);

document.addEventListener('keydown', (e) => {
  const accel = e.metaKey || e.ctrlKey;
  // ⌘F belongs to the find widget (`find.ts`). Leave the shortcuts alone
  // while typing in the find box or the service search.
  if (document.activeElement instanceof HTMLInputElement) return;
  if (typedInTerminal(e) || lineViewHidden()) return;
  if (accel && (e.key === 'a' || e.key === 'A')) {
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    selectAllVisible();
    return;
  }
  if (accel && (e.key === 'c' || e.key === 'C')) {
    // A real text selection wins — let the browser copy exactly that.
    if (!window.getSelection()?.isCollapsed) return;
    if (!buffer.selected.size) return;
    e.preventDefault();
    void copyEntries([...buffer.selected].sort((a, b) => a - b));
    return;
  }
  if (e.key === 'Escape') clearSelection();
});
