import { icon } from '../icon.js';
import { groupTile } from './group-tile.js';
import {
  KIND_ICON,
  filterCatalog,
  type CatalogItem,
  type CatalogSection,
  type NodeKind,
} from './node-catalog.js';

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

function sectionFor(
  section: CatalogSection,
  placed: ReadonlySet<string>,
): HTMLElement {
  const box = document.createElement('section');
  box.className = `pipeline-palette-section is-${section.kind}`;
  const title = document.createElement('h4');
  title.className = 'pipeline-palette-section-title';
  title.append(icon(KIND_ICON[section.kind]), section.title);
  box.append(title);
  for (const bucket of section.buckets) {
    const group = document.createElement('div');
    group.className = 'pipeline-palette-group';
    if (bucket.group) {
      const name = document.createElement('div');
      name.className = 'pipeline-palette-group-name';
      name.textContent = bucket.group.name;
      group.append(name);
    }
    const items = document.createElement('ul');
    for (const entry of bucket.items) {
      const item = document.createElement('li');
      item.appendChild(chipFor(entry, section.kind, placed));
      items.appendChild(item);
    }
    group.append(items);
    box.append(group);
  }
  return box;
}

export function buildPaletteList(
  sections: readonly CatalogSection[],
  placed: ReadonlySet<string>,
  query: string,
): HTMLElement {
  const list = document.createElement('div');
  list.className = 'pipeline-palette-groups';
  if (sections.length === 0) {
    list.appendChild(emptyNote(NO_ITEMS));
    return list;
  }
  const shown = filterCatalog(sections, query);
  for (const section of shown) list.appendChild(sectionFor(section, placed));
  if (shown.length === 0) list.appendChild(emptyNote(NO_MATCHES));
  return list;
}
