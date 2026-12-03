import { describe, it, expect } from 'vitest';
import mdMini from '../renderer/md-mini.js';

const { renderMarkdown } = mdMini;

describe('renderMarkdown', () => {
  it('renders headings, bullets, bold and inline code', () => {
    const out = renderMarkdown(
      "## What's Changed\n* fixed **the** thing\n* run `npm test`",
    );
    expect(out).toContain("<h3>What's Changed</h3>");
    expect(out).toContain('<ul>');
    expect(out).toContain('<strong>the</strong>');
    expect(out).toContain('<code>npm test</code>');
    expect(out.match(/<li>/g)).toHaveLength(2);
  });

  it('linkifies md links and bare URLs as data-href', () => {
    const out = renderMarkdown(
      'see [PR #38](https://github.com/o/r/pull/38) and https://x.dev/a',
    );
    expect(out).toContain('data-href="https://github.com/o/r/pull/38"');
    expect(out).toContain('href="#"'); // keyboard-focusable
    expect(out).toContain('PR #38</a>');
    expect(out).toContain('data-href="https://x.dev/a"');
    expect(out).toContain('>https://x.dev/a</a>');
  });

  it('escapes HTML so injected notes are safe', () => {
    const out = renderMarkdown('<script>alert(1)</script> & <b>');
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('&amp;');
  });

  it('does not corrupt loose numbers in text', () => {
    // A bare "3" must not be mistaken for a stashed-link placeholder.
    expect(renderMarkdown('bumped to version 3 today')).toContain(
      'version 3 today',
    );
  });

  it('tolerates empty input', () => {
    expect(renderMarkdown('')).toBe('');
    expect(renderMarkdown(null)).toBe('');
  });

  it('drops a heading with no content before the next heading', () => {
    const html = renderMarkdown(
      "## What's Changed\n### Changes\n* one\n\n## Kept\ntext\n## Trailing",
    );
    expect(html).not.toContain('What');
    expect(html).toContain('<h4>Changes</h4>');
    expect(html).toContain('<h3>Kept</h3>');
    expect(html).not.toContain('Trailing');
  });

  it('drops comments that only form once an inner one is removed', () => {
    const html = renderMarkdown('<!<!-- a -->-- b -->text');
    expect(html).toBe('<p>text</p>');
  });

  it('shows fenced code as escaped text, links and emphasis included', () => {
    const html = renderMarkdown(
      '````text\n<b>x</b> **y** [l](https://e.x) @alguien\n```\n````\nafter',
    );
    expect(html).toContain(
      '<pre><code>&lt;b&gt;x&lt;/b&gt; **y** [l](https://e.x) @alguien\n```</code></pre>',
    );
    expect(html).not.toContain('<a ');
    expect(html).toContain('<p>after</p>');
  });

  it('closes a fence only on a marker indented at most three spaces', () => {
    const html = renderMarkdown(
      '```\na\n    ```\n\t```\n# kept as code\n   ```\nafter',
    );
    expect(html).toBe(
      '<pre><code>a\n    ```\n\t```\n# kept as code</code></pre>\n<p>after</p>',
    );
  });

  it('opens a fence indented up to three spaces and strips that indentation from its content', () => {
    const html = renderMarkdown('  ```text\n  a\n    b\n c\nd\n  ```\nafter');
    expect(html).toBe('<pre><code>a\n  b\nc\nd</code></pre>\n<p>after</p>');
  });

  it('does not open a fence on a marker indented four spaces or more', () => {
    const html = renderMarkdown('    ```\n# heading\ntext');
    expect(html).not.toContain('<pre>');
    expect(html).toContain('<h2>heading</h2>');
  });

  it("renders GitHub's alerts and plain quotes", () => {
    const html = renderMarkdown(
      '> [!WARNING]\n> Texto generado\n> por una IA\n\n> una cita',
    );
    expect(html).toContain(
      '<div class="md-alert md-alert-warning"><p class="md-alert-title">Warning</p><p>Texto generado por una IA</p></div>',
    );
    expect(html).toContain('<blockquote><p>una cita</p></blockquote>');
  });

  it('renders numbered lists and underscore emphasis, not snake_case', () => {
    const html = renderMarkdown(
      '1. uno\n2. dos\n\n_… y 3 más._ snake_case_name',
    );
    expect(html.replace(/\n/g, '')).toContain(
      '<ol><li>uno</li><li>dos</li></ol>',
    );
    expect(html).toContain('<em>… y 3 más.</em> snake_case_name');
  });

  it('keeps the number an ordered list starts at', () => {
    const html = renderMarkdown('3. Retry\n4. Check\n\n0) zero\n\n1. one');
    expect(html.replace(/\n/g, '')).toBe(
      '<ol start="3"><li>Retry</li><li>Check</li></ol>' +
        '<ol start="0"><li>zero</li></ol>' +
        '<ol><li>one</li></ol>',
    );
  });

  it('starts a numbered list after a bullet list at its own number', () => {
    const html = renderMarkdown('- bullet\n2. second\n3. third');
    expect(html.replace(/\n/g, '')).toBe(
      '<ul><li>bullet</li></ul><ol start="2"><li>second</li><li>third</li></ol>',
    );
  });

  it('keeps an empty section when asked to, as GitHub does', () => {
    expect(
      renderMarkdown('### Vacía\n### Llena\ntexto', {
        keepEmptyHeadings: true,
      }),
    ).toContain('<h4>Vacía</h4>');
  });

  it('drops HTML comments, including ones spanning lines', () => {
    const md =
      '<!-- Release notes generated using configuration in .github/release.yml at v0.9.7 -->\n## Changes\n<!-- a\nb -->\n- one';
    const html = renderMarkdown(md);
    expect(html).not.toContain('Release notes generated');
    expect(html).not.toContain('&lt;!--');
    expect(html).toContain('one');
  });
});
