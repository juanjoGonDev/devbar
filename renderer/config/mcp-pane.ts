import type {
  McpClient,
  McpMutationResult,
  McpState,
} from '../../src/ipc-contract/mcp-api.js';
import { createAskCommandSection } from './ask-command-section.js';
import { createMcpActivity } from './mcp-activity.js';
import { createMcpClientSheet } from './mcp-client-sheet.js';
import { createMcpClientList } from './mcp-clients.js';
import type { McpElements } from './mcp-elements.js';
import {
  connectSnippet,
  serverStatus,
  type ConnectKind,
} from './mcp-format.js';
import { createRevokeDialog } from './mcp-revoke-dialog.js';
import { errorMessage, type ShowToast } from './toast.js';

/**
 * «MCP»: the server card (switch, status, transport), the ready-to-paste
 * commands that connect an assistant, the clients with their «⋯» menu,
 * permissions sheet and revoke confirmation, and the «Actividad» tab with the audit log. Main owns the state; this paints whatever `McpState`
 * it last reported (answers and `mcp:update` pushes alike) and forwards the
 * clicks.
 */

export interface McpPaneDeps {
  showToast: ShowToast;
  getGroups(): readonly { id: string; name: string }[];
  platform: string;
}

/** Repaint cadence, so «Último uso: hace …» keeps counting. */
const USAGE_REFRESH_MS = 30_000;

const KINDS: readonly ConnectKind[] = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'opencode',
  'codex',
  'other',
  'ai',
];

function isKind(value: string): value is ConnectKind {
  return (KINDS as readonly string[]).includes(value);
}

export function createMcpPane(els: McpElements, deps: McpPaneDeps): void {
  const { showToast } = deps;
  let state: McpState | null = null;
  let kind: ConnectKind = 'claude-code';

  const sheet = createMcpClientSheet(els.sheet, {
    showToast,
    getGroups: () => deps.getGroups(),
    platform: deps.platform,
    onState: (next) => apply(next),
  });
  createMcpActivity(els.activity, { showToast, platform: deps.platform });
  const clients = createMcpClientList(els.clients, {
    onReject: (client) => void mutate(window.api.rejectMcpClient(client.id)),
    onAllow: (client) => sheet.open(client),
    onPermissions: (client) => sheet.open(client),
    onRevoke: (client) => revoke.open(client, Date.now()),
    onForget: (client) => void forget(client),
    onRename: async (client, name) => {
      await mutate(window.api.updateMcpClient(client.id, { name }));
    },
  });
  const revoke = createRevokeDialog(els.revoke, {
    revoke: (client) => void mutate(window.api.revokeMcpClient(client.id)),
    focusMenuButton: (clientId) => clients.focusMenuButton(clientId),
  });

  /** True once main applied it and the pane repainted. */
  async function mutate(call: Promise<McpMutationResult>): Promise<boolean> {
    try {
      const result = await call;
      if (result.ok) apply(result.state);
      else showToast(result.error, 'error');
      return result.ok;
    } catch (err) {
      showToast(`Error: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /**
   * The forgotten row, with the «⋯» that had focus, is gone: focus moves to
   * another client's «⋯», or to the «Clientes» heading when none is visible.
   */
  async function forget(client: McpClient): Promise<void> {
    if (!(await mutate(window.api.forgetMcpClient(client.id)))) return;
    for (const other of state?.clients ?? []) {
      clients.focusMenuButton(other.id);
      // A «⋯» inside a folded «Revocados» cannot take focus.
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        focused.dataset.clientId === other.id
      )
        return;
    }
    els.clients.title.focus();
  }

  function renderServer(current: McpState): void {
    const { enabled, status, error } = els.server;
    enabled.checked = current.settings.enabled;
    enabled.disabled = false;
    const line = serverStatus(current);
    status.textContent = line.text;
    status.classList.toggle('is-on', line.tone === 'on');
    status.classList.toggle('is-error', line.tone === 'error');
    error.hidden = !current.error;
    error.textContent = current.error ?? '';
  }

  function renderConnect(current: McpState): void {
    const snippet = connectSnippet(current.connectCommand, kind);
    els.connect.code.textContent = snippet.code;
    els.connect.hint.textContent = snippet.hint;
  }

  function apply(next: McpState): void {
    state = next;
    renderServer(next);
    renderConnect(next);
    const now = Date.now();
    clients.render(next.clients, now);
    revoke.update(next.clients, now);
  }

  els.server.enabled.addEventListener('change', async () => {
    const toggle = els.server.enabled;
    toggle.disabled = true;
    try {
      apply(await window.api.setMcpEnabled(toggle.checked));
    } catch (err) {
      showToast(`Error: ${errorMessage(err)}`, 'error');
      if (state) renderServer(state);
      else toggle.checked = !toggle.checked;
    } finally {
      toggle.disabled = false;
    }
  });

  els.connect.kinds.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !isKind(target.value)) return;
    kind = target.value;
    if (state) renderConnect(state);
  });

  els.connect.copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.connect.code.textContent);
      showToast('Copiado', 'ok');
    } catch (err) {
      showToast(`No se pudo copiar: ${errorMessage(err)}`, 'error');
    }
  });

  window.api.onMcpUpdate(apply);
  createAskCommandSection();
  setInterval(() => {
    if (state) clients.render(state.clients, Date.now());
  }, USAGE_REFRESH_MS);
  window.api
    .getMcpState()
    .then(apply)
    .catch((err: unknown) =>
      showToast(`Error al leer el MCP: ${errorMessage(err)}`, 'error'),
    );
}
