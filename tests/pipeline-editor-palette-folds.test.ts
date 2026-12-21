// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  all,
  chain,
  click,
  editorHarness,
  query,
  textOf,
} from './helpers/pipeline-editor.js';

const STORAGE_KEY = 'pipeline-palette-collapsed';

function toggle(key: string): HTMLButtonElement {
  const found = all('.pipeline-palette-toggle').find(
    (candidate) => candidate.dataset.fold === key,
  );
  if (!(found instanceof HTMLButtonElement))
    throw new Error(`the panel has no "${key}" toggle`);
  return found;
}

function bodyOf(button: HTMLElement): HTMLElement {
  return query(`#${button.getAttribute('aria-controls') ?? ''}`);
}

function badgeOf(button: HTMLElement): HTMLElement {
  return query(
    `[data-fold="${button.dataset.fold ?? ''}"] .pipeline-palette-count`,
  );
}

function chipNames(): string[] {
  return all('.pipeline-palette-section.is-script .pipeline-chip')
    .filter((chip) => chip.closest('[hidden]') === null)
    .map((chip) => textOf(chip.querySelector('.pipeline-chip-name')));
}

function search(text: string): void {
  const input = query<HTMLInputElement>('.pipeline-palette-search');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('renderer/pipeline-editor.ts', () => {
  const { openWith } = editorHarness();

  describe('the panel’s folding styles', () => {
    it('lets a folded list hide although the panel lays its lists out as flex', () => {
      const css = fs.readFileSync(
        path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          '../renderer/styles.css',
        ),
        'utf8',
      );
      expect(css).toMatch(
        /\.pipeline-palette-group ul\[hidden\],\s*\.pipeline-palette-section-body\[hidden\]\s*\{\s*display: none;/,
      );
    });
  });

  describe('the panel’s folding groups', () => {
    it('shows every section and group open, each behind a disclosure button', async () => {
      await openWith(chain());
      const back = toggle('script:back');
      expect(back.type).toBe('button');
      expect(back.getAttribute('aria-expanded')).toBe('true');
      expect(back.getAttribute('aria-label')).toBe('Ocultar Back');
      expect(bodyOf(back).hidden).toBe(false);
      expect(badgeOf(back).hidden).toBe(true);
      expect(toggle('script').getAttribute('aria-label')).toBe(
        'Ocultar Scripts',
      );
      expect(chipNames()).toEqual(['Make setup', 'Seed', 'Install deps']);
    });

    it('folds a group on click, saying how many items it holds, and unfolds it again', async () => {
      await openWith(chain());
      const back = toggle('script:back');
      click(back);
      expect(back.getAttribute('aria-expanded')).toBe('false');
      expect(back.getAttribute('aria-label')).toBe('Mostrar Back, 2 elementos');
      expect(bodyOf(back).hidden).toBe(true);
      expect(textOf(badgeOf(back))).toBe('2');
      expect(badgeOf(back).hidden).toBe(false);
      expect(chipNames()).toEqual(['Install deps']);
      expect(localStorage.getItem(STORAGE_KEY)).toBe('["script:back"]');
      click(back);
      expect(back.getAttribute('aria-expanded')).toBe('true');
      expect(chipNames()).toEqual(['Make setup', 'Seed', 'Install deps']);
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    it('folds a whole section', async () => {
      await openWith(chain());
      const scripts = toggle('script');
      click(scripts);
      expect(scripts.getAttribute('aria-label')).toBe(
        'Mostrar Scripts, 3 elementos',
      );
      expect(chipNames()).toEqual([]);
    });

    it('keeps a folded group, and the focus on its button, across repaints', async () => {
      const { editor } = await openWith(chain());
      click(toggle('script:front'));
      toggle('script:front').focus();
      editor.entriesChanged();
      expect(toggle('script:front').getAttribute('aria-expanded')).toBe(
        'false',
      );
      expect(document.activeElement).toBe(toggle('script:front'));
      expect(textOf(badgeOf(toggle('script:front')))).toBe('1');
    });

    it('remembers which groups were folded the next time the editor opens', async () => {
      localStorage.setItem(STORAGE_KEY, '["script:back"]');
      await openWith(chain());
      expect(toggle('script:back').getAttribute('aria-expanded')).toBe('false');
      expect(toggle('script:front').getAttribute('aria-expanded')).toBe('true');
    });

    it('ignores a stored value it cannot read', async () => {
      localStorage.setItem(STORAGE_KEY, '{not json');
      await openWith(chain());
      expect(toggle('script:back').getAttribute('aria-expanded')).toBe('true');
    });

    it('opens the matching groups while searching and folds them back after', async () => {
      await openWith(chain());
      click(toggle('script:back'));
      click(toggle('script'));
      search('seed');
      expect(toggle('script:back').getAttribute('aria-expanded')).toBe('true');
      expect(chipNames()).toEqual(['Seed']);
      click(toggle('script:back'));
      expect(chipNames()).toEqual([]);
      search('');
      expect(toggle('script').getAttribute('aria-expanded')).toBe('false');
      click(toggle('script'));
      expect(toggle('script:back').getAttribute('aria-expanded')).toBe('false');
      expect(toggle('script:front').getAttribute('aria-expanded')).toBe('true');
      expect(localStorage.getItem(STORAGE_KEY)).toBe('["script:back"]');
    });
  });
});
