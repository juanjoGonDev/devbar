import type {
  McpAutonomyDuration,
  McpAutonomyOperation,
  McpAutonomyPatch,
  McpClient,
} from '../../src/ipc-contract/mcp-api.js';
import { byId } from '../dom.js';

const DURATIONS: readonly McpAutonomyDuration[] = [
  '30m',
  '2h',
  '8h',
  'session_ends',
  'devbar_quits',
  'indefinite',
];

const CLOCK = new Intl.DateTimeFormat('es-ES', {
  hour: '2-digit',
  minute: '2-digit',
});

export interface AutonomySection {
  fill(client: McpClient): void;
  patch(client: McpClient): McpAutonomyPatch | null;
  snapshot(): string;
}

interface Draft {
  enabled: boolean;
  duration: McpAutonomyDuration;
  operations: McpAutonomyOperation[];
  groups: 'all' | string[];
}

function autonomyStatus(client: McpClient, now: number): string {
  const { enabled, until, duration } = client.autonomy;
  if (!enabled) return 'Desactivado: todo te lo pregunta a ti.';
  if (until !== null && until <= now) return 'Caducado.';
  if (until !== null)
    return `Activo hasta las ${CLOCK.format(new Date(until))}.`;
  if (duration === 'session_ends') return 'Activo hasta que termine su sesión.';
  if (duration === 'devbar_quits') return 'Activo hasta que cierres DevBar.';
  return 'Activo sin límite de tiempo.';
}

export function createAutonomySection(
  getGroups: () => readonly { id: string; name: string }[],
): AutonomySection {
  const section = byId('mcp-sheet-autonomy-section', HTMLElement);
  const toggle = byId('mcp-sheet-autonomy', HTMLInputElement);
  const status = byId('mcp-sheet-autonomy-status', HTMLElement);
  const duration = byId('mcp-sheet-autonomy-duration', HTMLSelectElement);
  const some = byId('mcp-sheet-autonomy-some', HTMLInputElement);
  const chips = byId('mcp-sheet-autonomy-groups', HTMLDivElement);
  const ops = [
    ...section.querySelectorAll<HTMLInputElement>('[data-autonomy-op]'),
  ];
  let picked = new Set<string>();

  const renderChips = (): void => {
    chips.hidden = !some.checked;
    chips.replaceChildren(
      ...getGroups().map((group) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mcp-group-chip';
        chip.dataset.id = group.id;
        chip.textContent = group.name;
        chip.setAttribute('aria-pressed', String(picked.has(group.id)));
        chip.addEventListener('click', () => {
          if (picked.has(group.id)) picked.delete(group.id);
          else picked.add(group.id);
          chip.setAttribute('aria-pressed', String(picked.has(group.id)));
        });
        return chip;
      }),
    );
  };
  some.addEventListener('change', renderChips);

  const read = (): Draft => ({
    enabled: toggle.checked,
    duration: DURATIONS.find((d) => d === duration.value) ?? '2h',
    operations: ops
      .filter((box) => box.checked)
      .map((box) => box.dataset.autonomyOp as McpAutonomyOperation),
    groups: some.checked
      ? getGroups()
          .map((group) => group.id)
          .filter((id) => picked.has(id))
      : 'all',
  });

  return {
    fill(client) {
      section.hidden = client.status !== 'allowed';
      const { autonomy } = client;
      toggle.checked = autonomy.enabled;
      status.textContent = autonomyStatus(client, Date.now());
      duration.value = autonomy.duration;
      for (const box of ops)
        box.checked = autonomy.operations.includes(
          box.dataset.autonomyOp as McpAutonomyOperation,
        );
      some.checked = autonomy.groups !== 'all';
      picked = new Set(autonomy.groups === 'all' ? [] : autonomy.groups);
      renderChips();
    },
    patch(client) {
      if (client.status !== 'allowed') return null;
      const draft = read();
      const current = client.autonomy;
      const patch: McpAutonomyPatch = {};
      if (draft.enabled !== current.enabled) patch.enabled = draft.enabled;
      if (draft.duration !== current.duration) patch.duration = draft.duration;
      if (
        JSON.stringify(draft.operations) !== JSON.stringify(current.operations)
      )
        patch.operations = draft.operations;
      if (JSON.stringify(draft.groups) !== JSON.stringify(current.groups))
        patch.groups = draft.groups;
      return Object.keys(patch).length > 0 ? patch : null;
    },
    snapshot: () => JSON.stringify(read()),
  };
}
