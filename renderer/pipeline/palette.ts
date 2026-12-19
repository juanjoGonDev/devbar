import { icon } from '../icon.js';
import { groupTile } from './group-tile.js';
import {
  KIND_ICON,
  filterCatalog,
  type CatalogItem,
  type CatalogSection,
  type NodeKind,
} from './node-catalog.js';
import { createPaletteFolds, type PaletteFolds } from './palette-folds.js';

const NO_ITEMS =
  'Todavía no hay scripts, acciones, comandos ni otros workflows. Crea un pre-script arriba.';
const NO_MATCHES = 'Nada coincide con la búsqueda.';

function emptyNote(text: string): HTMLElement {
  const note = document.createElement('p');
  note.className = 'pipeline-palette-empty muted small';
  note.textContent = text;
  return note;
}

function kindTile(kind: NodeKind): HTMLElement {
  const tile = document.createElement('span');
  tile.className = `group-tile is-small pipeline-kind-tile is-${kind}`;
  tile.append(icon(KIND_ICON[kind]));
  return tile;
}

function chipFor(
  entry: CatalogItem,
  kind: NodeKind,
  placed: ReadonlySet<string>,
): HTMLElement {
  const isPlaced = placed.has(entry.key);
  const chip = document.createElement('div');
  chip.className = `pipeline-chip is-kind-${kind}`;
  chip.dataset.ref = entry.key;
  chip.draggable = !isPlaced && entry.blocked === null;
  if (isPlaced) {
    chip.classList.add('is-placed');
    chip.title = 'Ya está en el workflow';
  } else if (entry.blocked !== null) {
    chip.classList.add('is-blocked');
    chip.dataset.blocked = entry.blocked;
    chip.title = entry.blocked;
    chip.setAttribute('aria-disabled', 'true');
  } else {
    chip.title = 'Arrastra al lienzo';
  }
  const label = document.createElement('span');
  label.className = 'pipeline-chip-name';
  label.textContent = entry.name;
  const mark = icon(
    isPlaced ? 'check' : entry.blocked !== null ? 'ban' : 'grip-vertical',
  );
  mark.classList.add('pipeline-chip-mark');
  const tile = entry.group
    ? groupTile(entry.group, 'is-small')
    : kindTile(kind);
  chip.append(tile, label, mark);
  if (entry.blocked !== null) {
    const reason = document.createElement('span');
    reason.className = 'sr-only';
    reason.textContent = entry.blocked;
    chip.append(reason);
  }
  return chip;
}

interface FoldContext {
  folds: PaletteFolds;
  query: string;
}

let foldBodies = 0;

function itemCountText(count: number): string {
  return `${count} elemento${count === 1 ? '' : 's'}`;
}

function foldToggle(
  options: {
    key: string;
    name: string;
    count: number;
    lead: HTMLElement[];
    nameClass: string;
    box: HTMLElement;
    body: HTMLElement;
  },
  context: FoldContext,
): HTMLButtonElement {
  const { key, name, count, box, body } = options;
  body.id = `pipeline-palette-fold-${++foldBodies}`;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'pipeline-palette-toggle';
  toggle.dataset.fold = key;
  toggle.setAttribute('aria-controls', body.id);
  const chevron = icon('chevron-right');
  chevron.classList.add('pipeline-palette-chevron');
  const label = document.createElement('span');
  label.className = options.nameClass;
  label.textContent = name;
  const badge = document.createElement('span');
  badge.className = 'pipeline-palette-count';
  badge.setAttribute('aria-hidden', 'true');
  badge.textContent = String(count);
  toggle.append(chevron, ...options.lead, label, badge);
  const paint = (open: boolean): void => {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute(
      'aria-label',
      open ? `Ocultar ${name}` : `Mostrar ${name}, ${itemCountText(count)}`,
    );
    toggle.title = open ? 'Ocultar' : `Mostrar ${itemCountText(count)}`;
    badge.hidden = open;
    body.hidden = !open;
    box.classList.toggle('is-collapsed', !open);
  };
  paint(context.folds.isOpen(key, context.query));
  toggle.addEventListener('click', () =>
    paint(context.folds.toggle(key, context.query)),
  );
  return toggle;
}

function groupFor(
  section: CatalogSection,
  bucket: CatalogSection['buckets'][number],
  placed: ReadonlySet<string>,
  context: FoldContext,
): HTMLElement {
  const group = document.createElement('div');
  group.className = 'pipeline-palette-group';
  const items = document.createElement('ul');
  for (const entry of bucket.items) {
    const item = document.createElement('li');
    item.appendChild(chipFor(entry, section.kind, placed));
    items.appendChild(item);
  }
  if (bucket.group)
    group.append(
      foldToggle(
        {
          key: `${section.kind}:${bucket.group.id}`,
          name: bucket.group.name,
          count: bucket.items.length,
          lead: [],
          nameClass: 'pipeline-palette-group-name',
          box: group,
          body: items,
        },
        context,
      ),
    );
  group.append(items);
  return group;
}

function sectionFor(
  section: CatalogSection,
  placed: ReadonlySet<string>,
  context: FoldContext,
): HTMLElement {
  const box = document.createElement('section');
  box.className = `pipeline-palette-section is-${section.kind}`;
  const body = document.createElement('div');
  body.className = 'pipeline-palette-section-body';
  for (const bucket of section.buckets)
    body.append(groupFor(section, bucket, placed, context));
  const title = document.createElement('h4');
  title.className = 'pipeline-palette-section-title';
  title.append(
    foldToggle(
      {
        key: section.kind,
        name: section.title,
        count: section.buckets.reduce((n, b) => n + b.items.length, 0),
        lead: [icon(KIND_ICON[section.kind])],
        nameClass: 'pipeline-palette-section-name',
        box,
        body,
      },
      context,
    ),
  );
  box.append(title, body);
  return box;
}

function buildPaletteList(
  sections: readonly CatalogSection[],
  placed: ReadonlySet<string>,
  query: string,
  folds: PaletteFolds,
): HTMLElement {
  const list = document.createElement('div');
  list.className = 'pipeline-palette-groups';
  if (sections.length === 0) {
    list.appendChild(emptyNote(NO_ITEMS));
    return list;
  }
  const shown = filterCatalog(sections, query);
  const context = { folds, query };
  for (const section of shown)
    list.appendChild(sectionFor(section, placed, context));
  if (shown.length === 0) list.appendChild(emptyNote(NO_MATCHES));
  return list;
}

export function createPalette(host: HTMLElement): {
  paint(
    sections: readonly CatalogSection[],
    placed: ReadonlySet<string>,
    query: string,
  ): void;
} {
  const folds = createPaletteFolds();
  return {
    paint(sections, placed, query) {
      const active = document.activeElement;
      const fold =
        active instanceof HTMLElement && host.contains(active)
          ? active.dataset.fold
          : undefined;
      host.replaceChildren(buildPaletteList(sections, placed, query, folds));
      if (fold === undefined) return;
      Array.from(host.querySelectorAll<HTMLElement>('[data-fold]'))
        .find((toggle) => toggle.dataset.fold === fold)
        ?.focus({ preventScroll: true });
    },
  };
}
