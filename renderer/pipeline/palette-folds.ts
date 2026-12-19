import { readStoredValue, writeStoredValue } from '../config/resize-handle.js';

const STORAGE_KEY = 'pipeline-palette-collapsed';

export interface PaletteFolds {
  isOpen(key: string, query: string): boolean;
  toggle(key: string, query: string): boolean;
}

function readCollapsed(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(readStoredValue(STORAGE_KEY) ?? '[]');
    if (Array.isArray(parsed))
      return new Set(
        parsed.filter((value): value is string => typeof value === 'string'),
      );
  } catch {
    return new Set();
  }
  return new Set();
}

export function createPaletteFolds(): PaletteFolds {
  const collapsed = readCollapsed();
  const hiddenWhileSearching = new Set<string>();
  let lastNeedle = '';

  function foldsFor(query: string): Set<string> | null {
    const needle = query.trim().toLocaleLowerCase();
    if (needle !== lastNeedle) {
      lastNeedle = needle;
      hiddenWhileSearching.clear();
    }
    return needle === '' ? null : hiddenWhileSearching;
  }

  return {
    isOpen(key, query) {
      return !(foldsFor(query) ?? collapsed).has(key);
    },
    toggle(key, query) {
      const searching = foldsFor(query);
      const set = searching ?? collapsed;
      if (set.has(key)) set.delete(key);
      else set.add(key);
      if (searching === null)
        writeStoredValue(
          STORAGE_KEY,
          collapsed.size > 0 ? JSON.stringify([...collapsed]) : null,
        );
      return !set.has(key);
    },
  };
}
