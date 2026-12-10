// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { click, el, mcpState, openMcp, visible } from './helpers/mcp.js';
import type { RendererWindow } from './helpers/renderer-dom.js';

const STATE = {
  installed: false,
  location: '/home/ana/.local/bin/devbar',
  inPath: true,
};

describe('renderer/config/ask-command-section.ts', () => {
  let win: RendererWindow | null = null;
  afterEach(() => {
    win?.close();
    win = null;
  });

  it('offers to install the command and shows where it went', async () => {
    win = await openMcp(mcpState());
    await win.settle('getAskCommand', STATE);
    expect(visible(el('ask-command-status'))).toBe('No instalado en tu PATH.');
    expect(visible(el('ask-command-toggle'))).toBe(
      'Instalar el comando devbar',
    );
    click(el('ask-command-toggle'));
    expect(win.callCount('installAskCommand')).toBe(1);
    await win.settle('installAskCommand', {
      ok: true,
      state: { ...STATE, installed: true },
    });
    expect(visible(el('ask-command-status'))).toBe(
      'Instalado: /home/ana/.local/bin/devbar',
    );
    expect(visible(el('ask-command-toggle'))).toBe('Quitar del PATH');
    click(el('ask-command-toggle'));
    expect(win.callCount('uninstallAskCommand')).toBe(1);
  });

  it('warns when the folder is not in the PATH, and shows an error', async () => {
    win = await openMcp(mcpState());
    await win.settle('getAskCommand', {
      ...STATE,
      installed: true,
      inPath: false,
    });
    expect(visible(el('ask-command-status'))).toBe(
      'Instalado en /home/ana/.local/bin/devbar, pero esa carpeta no está en tu PATH.',
    );
    click(el('ask-command-toggle'));
    await win.settle('uninstallAskCommand', {
      ok: false,
      error: 'No se pudo quitar: EACCES',
    });
    expect(el('ask-command-error').hidden).toBe(false);
    expect(visible(el('ask-command-error'))).toBe('No se pudo quitar: EACCES');
  });

  it('hides the button where the command cannot be installed', async () => {
    win = await openMcp(mcpState());
    await win.settle('getAskCommand', null);
    expect(visible(el('ask-command-status'))).toBe(
      'No disponible en esta copia de DevBar.',
    );
    expect(el('ask-command-toggle').hidden).toBe(true);
  });
});
