import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The install dialog's fixed-size window: its resume hint must stay on one
 * line, and a hidden command must take no room. A static-source contract
 * over the shipped CSS, like tray-row-css-contract.test.ts.
 */

const css = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../renderer/styles.css',
  ),
  'utf8',
);

/** Declarations of the LAST rule whose selector list is exactly `selector`. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [
    ...css.matchAll(new RegExp(`(?:^|\\n|})\\s*${escaped}\\s*{([^}]*)}`, 'g')),
  ];
  const body = matches.at(-1)?.[1];
  if (body === undefined) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(
    body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(';')
      .map((decl) => decl.split(':').map((part) => part.trim()))
      .filter((pair): pair is [string, string] => pair.length >= 2)
      .map(([prop, ...value]) => [prop, value.join(':')]),
  );
}

describe('install dialog layout (renderer/styles.css)', () => {
  it('clamps the resume hint to one line with an ellipsis', () => {
    const hint = rule('.prescript-confirm .pc-resume small');
    expect(hint['white-space']).toBe('nowrap');
    expect(hint.overflow).toBe('hidden');
    expect(hint['text-overflow']).toBe('ellipsis');
  });

  it('lets the hidden command take no room', () => {
    expect(rule('.prescript-confirm #pc-cmd[hidden]').display).toBe('none');
  });
});
