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

/**
 * The first drawn line the reader can actually see. Rows inside a folded
 * stack are drawn but hidden (`.folded`, `display: none`): they have no box
 * and read 0 for their top and height, so they are skipped.
 *
 * ponytail: a linear scan, because those zeros break the ordering a binary
 * search needs. The drawn window caps at 900 rows (`WINDOW_ROWS +
 * EDGE_CHUNK` in `log-view/pane.ts`); binary-search the laid-out rows if
 * that cap ever grows by an order of magnitude.
 */
export function topEntryInView(): number {
  for (const row of linesEl.children as HTMLCollectionOf<HTMLElement>) {
    if (row.classList.contains('folded')) continue;
    if (row.offsetTop + row.offsetHeight > mainEl.scrollTop)
      return Number(row.dataset.eidx);
  }
  return buffer.visible[0] ?? 0;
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

/**
 * Put the line the reader was on back where it was, rows rewrapped or not.
 * A line read partway in that rewrapped shorter than the part scrolled past
 * keeps at least its last pixel on screen, rather than leaving it.
 */
export function keepReadingPlace(place: ReadingPlace | null): void {
  const row = place && drawnRow(place.entry);
  if (!place || !row) return;
  mainEl.scrollTop =
    row.offsetTop - Math.max(place.offset, 1 - row.offsetHeight);
}
