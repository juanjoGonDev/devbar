/**
 * Where the reader is in the log: the first line they can see, and putting
 * it back where it was after something rewraps every row.
 *
 * The find bar needs both. It starts searching from the line on screen, and
 * while it is open `main` gives the tick lane its width, so every drawn row
 * rewraps and the same `scrollTop` would show other lines. It puts the place
 * back the moment it opens or closes, before it searches or filters: reading
 * a row's `offsetTop` lays the rewrapped rows out first.
 */
import { buffer } from './buffer.js';
import { linesEl, mainEl } from './elements.js';
import { view } from './view.js';

/** A line the reader has on screen, and how far it sits from the top. */
export interface ReadingPlace {
  entry: number;
  offset: number;
}

/** The first drawn line the reader can actually see. */
export function topEntryInView(): number {
  const rows = linesEl.children;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const row = rows[mid] as HTMLElement;
    if (row.offsetTop + row.offsetHeight <= mainEl.scrollTop) lo = mid + 1;
    else hi = mid;
  }
  const row = rows[lo] as HTMLElement | undefined;
  return row ? Number(row.dataset.eidx) : (buffer.visible[0] ?? 0);
}

function drawnRow(entryIndex: number): HTMLElement | null {
  return linesEl.querySelector<HTMLElement>(`.line[data-eidx="${entryIndex}"]`);
}

/**
 * The line the reader is on, for `keepReadingPlace` once the rows have
 * rewrapped. Nothing while following the tail, which the pane keeps at the
 * tail on its own.
 */
export function readingPlace(): ReadingPlace | null {
  if (view.live.following) return null;
  const entry = topEntryInView();
  const row = drawnRow(entry);
  return row ? { entry, offset: row.offsetTop - mainEl.scrollTop } : null;
}

/** Put the line the reader was on back where it was, rows rewrapped or not. */
export function keepReadingPlace(place: ReadingPlace | null): void {
  const row = place && drawnRow(place.entry);
  if (place && row) mainEl.scrollTop = row.offsetTop - place.offset;
}
