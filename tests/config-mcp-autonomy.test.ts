// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { group } from './helpers/config-window.js';
import {
  auditEntry,
  click,
  el,
  mcpClient,
  mcpState,
  openMcp,
  visible,
} from './helpers/mcp.js';
import { openActivity, row } from './helpers/mcp-activity.js';
import type { RendererWindow } from './helpers/renderer-dom.js';
import type { McpClient } from '../src/ipc-contract/mcp-api.js';

const NOW = new Date(2026, 10, 3, 12, 45).getTime();
const HOUR = 3_600_000;

const ALLOWED = mcpClient('Claude Code');

async function openWith(clients: McpClient[]): Promise<RendererWindow> {
  const win = await openMcp(mcpState({ clients }));
  await win.settle('listGroups', [group('Back'), group('Front')]);
  return win;
}

function openSheet(name: string): void {
  const found = [...document.querySelectorAll<HTMLElement>('.mcp-client')].find(
    (r) => r.querySelector('.mcp-client-name')?.textContent === name,
  );
  if (!found) throw new Error(`no row for ${name}`);
  click(found.querySelector('.remote-menu-btn'));
  const item = [...found.querySelectorAll('[role="menuitem"]')].find(
    (each) => visible(each) === 'Permisos',
  );
  click(item ?? null);
}

const submit = (): void => {
  el<HTMLFormElement>('mcp-sheet-form').dispatchEvent(
    new Event('submit', { cancelable: true }),
  );
};
const toggle = (): HTMLInputElement =>
  el<HTMLInputElement>('mcp-sheet-autonomy');
const op = (name: string): HTMLInputElement => {
  const found = el(
    'mcp-sheet-autonomy-section',
  ).querySelector<HTMLInputElement>(`[data-autonomy-op="${name}"]`);
  if (!found) throw new Error(`no operation ${name}`);
  return found;
};
const lastPatch = (win: RendererWindow): unknown =>
  win.argsFor('updateMcpClient').at(-1)?.[1];

let win: RendererWindow | null = null;

describe('renderer/config/mcp-autonomy-section.ts', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    win?.close();
    win = null;
    vi.useRealTimers();
  });

  it('shows the section only for an allowed client, off by default', async () => {
    win = await openWith([ALLOWED]);
    openSheet('Claude Code');
    expect(el('mcp-sheet-autonomy-section').hidden).toBe(false);
    expect(toggle().checked).toBe(false);
    expect(visible(el('mcp-sheet-autonomy-status'))).toBe(
      'Desactivado: todo te lo pregunta a ti.',
    );
    expect(el<HTMLSelectElement>('mcp-sheet-autonomy-duration').value).toBe(
      '2h',
    );
    expect(op('process_ask').checked).toBe(true);
    expect(el('mcp-sheet-autonomy-groups').hidden).toBe(true);
  });

  it('tells until when an active client may answer', async () => {
    win = await openWith([
      mcpClient('Claude Code', {
        autonomy: {
          ...ALLOWED.autonomy,
          enabled: true,
          since: NOW,
          until: NOW + 2 * HOUR,
        },
      }),
    ]);
    openSheet('Claude Code');
    expect(toggle().checked).toBe(true);
    expect(visible(el('mcp-sheet-autonomy-status'))).toBe(
      'Activo hasta las 14:45.',
    );
  });

  it('sends only what changed in the autonomy', async () => {
    win = await openWith([ALLOWED]);
    openSheet('Claude Code');
    toggle().checked = true;
    el<HTMLSelectElement>('mcp-sheet-autonomy-duration').value = '30m';
    op('element_confirm').checked = false;
    submit();
    expect(lastPatch(win)).toMatchObject({
      autonomy: {
        enabled: true,
        duration: '30m',
        operations: ['mcp_confirm', 'prescript_confirm', 'process_ask'],
      },
    });
  });

  it('narrows the autonomy to the groups picked', async () => {
    win = await openWith([ALLOWED]);
    openSheet('Claude Code');
    const some = el<HTMLInputElement>('mcp-sheet-autonomy-some');
    some.checked = true;
    some.dispatchEvent(new Event('change'));
    const front = [
      ...el('mcp-sheet-autonomy-groups').querySelectorAll('button'),
    ].find((b) => b.textContent === 'Front');
    click(front ?? null);
    submit();
    expect(lastPatch(win)).toMatchObject({
      autonomy: { groups: ['group-Front'] },
    });
  });

  it('leaves the autonomy out when nothing in it changed', async () => {
    win = await openWith([ALLOWED]);
    openSheet('Claude Code');
    el<HTMLInputElement>('mcp-sheet-redact').checked = false;
    submit();
    expect(lastPatch(win)).not.toHaveProperty('autonomy');
  });
});

describe('the «Auto» badge in «Actividad»', () => {
  afterEach(() => {
    win?.close();
    win = null;
  });

  it('marks what the assistant answered with its reason', async () => {
    win = await openActivity([
      auditEntry('a1', {
        tool: 'answer_pending',
        answeredBy: 'client',
        reason: 'Es un build local',
      }),
      auditEntry('a2', { tool: 'start', answeredBy: 'auto' }),
      auditEntry('a3', { tool: 'start', answeredBy: 'user' }),
    ]);
    const first = row('a1').querySelector<HTMLElement>('.mcp-entry-auto');
    expect(visible(first)).toBe('Auto');
    expect(first?.dataset.tip).toBe(
      'Respondido por el asistente en modo autónomo. Motivo: Es un build local',
    );
    expect(
      row('a2').querySelector('.mcp-entry-auto')?.getAttribute('data-tip'),
    ).toBe('Aprobado automáticamente en modo autónomo');
    expect(row('a3').querySelector('.mcp-entry-auto')).toBeNull();
  });
});
