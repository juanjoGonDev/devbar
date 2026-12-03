const SENT = String.fromCharCode(0xe000);

export function escapeHtml(value: unknown): string {
  return String(value).replace(
    /[&<>"]/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
      })[char] ?? char,
  );
}

function inline(text: string): string {
  const links: string[] = [];
  const stash = (url: string, label: string): string => {
    const index = links.push(`<a data-href="${url}" href="#">${label}</a>`) - 1;
    return `${SENT}${index}${SENT}`;
  };
  let out = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_match, label: string, url: string) =>
      stash(escapeHtml(url), escapeHtml(label)),
  );
  out = out.replace(/(https?:\/\/[^\s<]+)/g, (url) =>
    stash(escapeHtml(url), escapeHtml(url)),
  );
  out = escapeHtml(out)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    // _emphasis_ between word boundaries only: snake_case stays as it is.
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=$|[\s.,;:!?)])/g, '$1<em>$2</em>');
  return out.replace(
    new RegExp(`${SENT}(\\d+)${SENT}`, 'g'),
    (_match, index: string) => links[Number(index)] ?? '',
  );
}

// GitHub's generated release notes open with an HTML comment. Repeat until
// stable: removing one comment can join the text around it into another.
function stripComments(text: string): string {
  let previous: string;
  let out = text;
  do {
    previous = out;
    out = out.replace(/<!--[\s\S]*?-->/g, '');
  } while (out !== previous);
  return out;
}

/** GitHub's alert kinds, titled as GitHub shows them. */
const ALERTS: Readonly<Record<string, string>> = {
  NOTE: 'Note',
  TIP: 'Tip',
  IMPORTANT: 'Important',
  WARNING: 'Warning',
  CAUTION: 'Caution',
};

/** A quote's lines as paragraphs: blank lines split them, others join. */
function paragraphs(lines: readonly string[]): string {
  return lines
    .join('\n')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${inline(block.replace(/\n/g, ' '))}</p>`)
    .join('');
}

/** `> …` lines: one of GitHub's alerts when it opens with `[!KIND]`. */
function quoteHtml(lines: readonly string[]): string {
  const kind = /^\[!(\w+)\]$/.exec(lines[0]?.trim() ?? '')?.[1]?.toUpperCase();
  const title = kind ? ALERTS[kind] : undefined;
  if (!kind || !title) return `<blockquote>${paragraphs(lines)}</blockquote>`;
  return `<div class="md-alert md-alert-${kind.toLowerCase()}"><p class="md-alert-title">${title}</p>${paragraphs(lines.slice(1))}</div>`;
}

/**
 * The subset of GitHub Markdown DevBar shows: headings, lists, paragraphs,
 * quotes and alerts, and fenced code (escaped, never interpreted). An empty
 * section is dropped unless `keepEmptyHeadings` (an issue keeps it).
 */
export function renderMarkdown(
  source: unknown,
  options: { keepEmptyHeadings?: boolean } = {},
): string {
  const lines = stripComments(String(source ?? '')).split(/\r?\n/);
  const html: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let quote: string[] | null = null;
  let fence: { mark: string; indent: number; lines: string[] } | null = null;
  // A heading is held back until content follows it, so an empty wrapper
  // such as GitHub's "What's Changed" above our categories never renders.
  let pendingHeading: string | null = null;
  const emit = (chunk: string): void => {
    if (pendingHeading) html.push(pendingHeading);
    pendingHeading = null;
    html.push(chunk);
  };
  const closeBlocks = (): void => {
    if (list) html.push(`</${list}>`);
    list = null;
    if (quote) emit(quoteHtml(quote));
    quote = null;
  };
  // `start` is a parsed number, so the attribute never carries raw text.
  const openList = (tag: 'ul' | 'ol', start = 1): void => {
    if (list === tag) return;
    closeBlocks();
    emit(start === 1 ? `<${tag}>` : `<${tag} start="${start}">`);
    list = tag;
  };
  const head = (chunk: string): void => {
    if (options.keepEmptyHeadings) emit(chunk);
    else pendingHeading = chunk;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (fence) {
      // A closing marker may sit at most three spaces in (CommonMark).
      const closing = line.replace(/^ {0,3}/, '');
      if (
        closing.length >= fence.mark.length &&
        [...closing].every((char) => char === fence?.mark[0])
      ) {
        emit(`<pre><code>${escapeHtml(fence.lines.join('\n'))}</code></pre>`);
        fence = null;
      } else {
        const indent = fence.indent;
        fence.lines.push(raw.replace(/^ +/, (spaces) => spaces.slice(indent)));
      }
      continue;
    }
    // An opening marker may sit at most three spaces in; its content loses
    // up to that much indentation (CommonMark).
    const open = /^( {0,3})(`{3,}|~{3,})[\w-]*$/.exec(line);
    const quoted = /^>\s?(.*)$/.exec(line);
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^[*-]\s+(.*)$/.exec(line);
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (open) {
      closeBlocks();
      fence = {
        mark: open[2] ?? '```',
        indent: open[1]?.length ?? 0,
        lines: [],
      };
    } else if (quoted) {
      if (list) html.push(`</${list}>`);
      list = null;
      (quote ??= []).push(quoted[1] ?? '');
    } else if (heading) {
      closeBlocks();
      const level = Math.min((heading[1] ?? '#').length + 1, 6);
      head(`<h${level}>${inline(heading[2] ?? '')}</h${level}>`);
    } else if (bullet) {
      openList('ul');
      html.push(`<li>${inline(bullet[1] ?? '')}</li>`);
    } else if (numbered) {
      const start = Number.parseInt(numbered[1] ?? '1', 10);
      openList('ol', Number.isSafeInteger(start) ? start : 1);
      html.push(`<li>${inline(numbered[2] ?? '')}</li>`);
    } else if (line === '') {
      closeBlocks();
    } else {
      closeBlocks();
      emit(`<p>${inline(line)}</p>`);
    }
  }
  // An unclosed fence runs to the end, as on GitHub.
  if (fence)
    emit(`<pre><code>${escapeHtml(fence.lines.join('\n'))}</code></pre>`);
  closeBlocks();
  return html.join('\n');
}

const mdMini = { renderMarkdown, escapeHtml };
export default mdMini;
