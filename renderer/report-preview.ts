import { renderMarkdown } from './md-mini.js';

/** Where the report is published, as GitHub names the repository. */
const REPO = 'juanjoGonDev/devbar';

/**
 * The issue as GitHub will show it: its title, state and label, and the
 * body rendered from the very Markdown that will be published. Everything
 * in it is escaped (src: renderer/md-mini.ts), and template prompts nobody
 * answered yet («(describe el problema)») show as such.
 */
export function paintIssuePreview(
  root: HTMLElement,
  title: string,
  body: string,
  viaGh: boolean,
): void {
  const heading = root.querySelector<HTMLElement>('[data-issue-title]');
  if (heading) heading.textContent = title.trim() || 'Sin título';
  const where = root.querySelector<HTMLElement>('[data-issue-where]');
  if (where)
    where.textContent = viaGh
      ? `${REPO} · lo publicarás tú, con tu cuenta de gh`
      : `${REPO} · se abrirá el formulario de GitHub ya relleno, con el texto también en el portapapeles`;
  const target = root.querySelector<HTMLElement>('[data-issue-body]');
  if (!target) return;
  target.innerHTML = renderMarkdown(body, { keepEmptyHeadings: true });
  for (const paragraph of target.querySelectorAll('p'))
    if (/^\(.*\)$/.test(paragraph.textContent.trim()))
      paragraph.classList.add('md-placeholder');
}
