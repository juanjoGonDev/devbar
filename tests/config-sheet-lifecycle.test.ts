// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  command,
  group,
  openConfigWindow,
  recordApiCalls,
} from './helpers/config-window.js';
import type { RendererWindow } from './helpers/renderer-dom.js';
import type { Group } from '../src/domain-types.js';
import { tipOf } from './helpers/tip.js';

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no #${id}`);
  return found as T;
}

function input(id: string): HTMLInputElement {
  return el<HTMLInputElement>(id);
}

function click(target: Element | null | undefined): void {
  target?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function dialog(): HTMLDialogElement {
  return el<HTMLDialogElement>('sub-dialog');
}

function submit(): void {
  el('sub-form').dispatchEvent(new Event('submit', { cancelable: true }));
}

function editButtonIn(selector: string): HTMLButtonElement {
  const row = document.querySelector<HTMLElement>(selector);
  const found = [
    ...(row?.querySelectorAll<HTMLButtonElement>('button') ?? []),
  ].find((b) => tipOf(b) === 'Editar');
  if (!found) throw new Error(`no edit button in ${selector}`);
  return found;
}

function payload(calls: unknown[][]): Record<string, unknown> {
  const last = calls.at(-1);
  if (!last) throw new Error('nothing was saved');
  return last[1] as Record<string, unknown>;
}

describe('renderer/config/sheet-lifecycle.ts', () => {
  let win: RendererWindow | null = null;

  afterEach(() => {
    win?.close();
    win = null;
    vi.restoreAllMocks();
    localStorage.clear();
  });

  async function open(extra: Partial<Group> = {}): Promise<RendererWindow> {
    win = await openConfigWindow();
    await win.settle('listGroups', [group('api', extra)]);
    return win;
  }

  it('writes a command that ends but keeps running outside, with its check and stop', async () => {
    await open({
      commands: [
        command('db', {
          lifecycle: {
            persistent: false,
            check: 'docker compose ps -q',
            checkNeedsOutput: true,
            stop: 'docker compose down',
          },
        }),
      ],
    });
    click(editButtonIn('.sub-item-list[data-kind="command"] .sub-item-row'));
    expect(input('sf-lifecycle-launcher').checked).toBe(true);
    expect(el<HTMLElement>('sf-lifecycle-stop-field').hidden).toBe(false);
    expect(
      dialog().querySelector('[data-section="lifecycle"] .sheet-badge')
        ?.textContent,
    ).toBe('termina y sigue fuera · comprobación · parada');
    input('sf-lifecycle-stop').value = ' docker compose stop ';
    const saves = recordApiCalls('saveCommand');
    submit();
    expect(payload(saves).lifecycle).toEqual({
      persistent: false,
      check: 'docker compose ps -q',
      checkNeedsOutput: true,
      stop: 'docker compose stop',
    });
  });

  it('keeps the stop command when the command goes back to staying in the foreground', async () => {
    await open({
      commands: [
        command('db', {
          lifecycle: {
            persistent: false,
            check: null,
            checkNeedsOutput: false,
            stop: 'docker compose down',
          },
        }),
      ],
    });
    click(editButtonIn('.sub-item-list[data-kind="command"] .sub-item-row'));
    const persistent = input('sf-lifecycle-persistent');
    persistent.checked = true;
    persistent.dispatchEvent(new Event('change', { bubbles: true }));
    expect(el<HTMLElement>('sf-lifecycle-launcher-hint').hidden).toBe(true);
    const saves = recordApiCalls('saveCommand');
    submit();
    expect(payload(saves).lifecycle).toEqual({
      persistent: true,
      check: null,
      checkNeedsOutput: false,
      stop: 'docker compose down',
    });
  });
});
