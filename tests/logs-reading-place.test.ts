// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountLogsDom } from './helpers/logs-dom.js';

/**
 * `renderer/logs/reading-place.ts` finds the line the reader has on screen
 * and puts it back after the rows rewrap. jsdom lays nothing out, so each
 * test draws its rows with the boxes a browser would give them.
 */
type ReadingPlaceModule = typeof import('../renderer/logs/reading-place.js');
type ElementsModule = typeof import('../renderer/logs/elements.js');

describe('renderer/logs/reading-place.ts', () => {
  let readingPlace: ReadingPlaceModule;
  let elements: ElementsModule;
  /** Each drawn row's box: its top inside `#lines`, and its height. */
  const box = new Map<Element, { top: number; height: number }>();

  beforeEach(async () => {
    mountLogsDom();
    readingPlace = await import('../renderer/logs/reading-place.js');
    elements = await import('../renderer/logs/elements.js');
    box.clear();
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(
      function (this: HTMLElement) {
        return box.get(this)?.top ?? 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
      function (this: HTMLElement) {
        return box.get(this)?.height ?? 0;
      },
    );
    Object.defineProperty(elements.mainEl, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * One `.line` per height, stacked from the top of `#lines`. A `null` is a
   * row inside a folded stack: `display: none` leaves it no box, so it reads
   * 0 for its top and its height wherever it sits.
   */
  function drawRows(heights: readonly (number | null)[]): HTMLElement[] {
    let top = 0;
    return heights.map((height, entryIndex) => {
      const row = document.createElement('div');
      row.className = height === null ? 'line folded' : 'line';
      row.dataset.eidx = String(entryIndex);
      elements.linesEl.append(row);
      box.set(row, height === null ? { top: 0, height: 0 } : { top, height });
      top += height ?? 0;
      return row;
    });
  }

  describe('topEntryInView', () => {
    it('finds the line on screen past a folded stack', () => {
      // Bottoms 20, 40, 60, 80, (folded: 0), 100, 120, 140.
      drawRows([20, 20, 20, 20, null, 20, 20, 20]);
      elements.mainEl.scrollTop = 45;
      expect(readingPlace.topEntryInView()).toBe(2);
    });
  });

  describe('keepReadingPlace', () => {
    it('keeps a line read partway in on screen when it rewraps shorter', async () => {
      const { view } = await import('../renderer/logs/view.js');
      view.live = { following: false, cause: 'scroll', unseen: 0 };
      const [above, read] = drawRows([20, 40, 20]);
      if (!above || !read) throw new Error('the rows were not drawn');
      elements.mainEl.scrollTop = 50; // 30px into the 40px line
      const place = readingPlace.readingPlace();
      // The bar closed: `main` is wider again and both lines wrap shorter.
      box.set(above, { top: 0, height: 10 });
      box.set(read, { top: 10, height: 20 });
      readingPlace.keepReadingPlace(place);
      const { scrollTop } = elements.mainEl;
      expect(read.offsetTop).toBeLessThanOrEqual(scrollTop);
      expect(read.offsetTop + read.offsetHeight).toBeGreaterThan(scrollTop);
    });
  });
});
