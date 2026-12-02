// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  loadRendererWindow,
  type RendererWindow,
} from './helpers/renderer-dom.js';
import { iconText } from './helpers/icon-text.js';
import { tipOf } from './helpers/tip.js';
import type { PendingReport } from '../src/ipc-contract.js';

const error: PendingReport = {
  id: 'e1',
  origin: { kind: 'error' },
  detail: 'tray rebuild failed: boom',
};
const assistant: PendingReport = {
  id: 'a1',
  origin: { kind: 'assistant', client: 'Claude Code' },
  detail: '',
};

const strip = (): HTMLElement => {
  const el = document.getElementById('report-strip');
  if (!el) throw new Error('missing #report-strip');
  return el;
};
const text = (): string => iconText(strip()).replace(/\s+/g, ' ').trim();
const button = (label: string): HTMLButtonElement => {
  const found = Array.from(strip().querySelectorAll('button')).find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`missing button ${label}`);
  return found;
};

describe('renderer/tray/report-strip.ts', () => {
  let tray: RendererWindow | null = null;

  afterEach(() => {
    tray?.close();
    tray = null;
    vi.restoreAllMocks();
  });

  async function openTray(): Promise<RendererWindow> {
    tray = await loadRendererWindow({
      html: 'tray.html',
      load: () => import('../renderer/tray.js'),
      values: { platform: 'macos' },
    });
    return tray;
  }

  it('stays hidden while nothing waits to be reported', async () => {
    const win = await openTray();
    await win.settle('pendingReports', []);
    expect(strip().hidden).toBe(true);
  });

  it('shows the newest report, who detected it and how many wait behind', async () => {
    const win = await openTray();
    await win.settle('pendingReports', [assistant, error]);
    expect(strip().hidden).toBe(false);
    expect(text()).toContain('«Claude Code» ha detectado un problema');
    expect(text()).toContain('+1');
  });

  it('names a detected error and keeps its line for the tooltip', async () => {
    const win = await openTray();
    await win.settle('pendingReports', [error]);
    expect(text()).toContain('DevBar ha detectado un error');
    expect(text()).not.toContain('+');
    expect(tipOf(strip().querySelector('.strip-title'))).toBe(
      'tray rebuild failed: boom',
    );
  });

  it('opens that report, or dismisses it', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const win = await openTray();
    await win.settle('pendingReports', [assistant, error]);
    now.mockReturnValue(5_000);
    // «Revisar…» for an assistant's report, as its notice says.
    button('Revisar…').click();
    now.mockReturnValue(6_000);
    button('Descartar el reporte').click();
    expect(win.argsFor('openReport')).toEqual([['a1']]);
    expect(win.argsFor('dismissReport')).toEqual([['a1']]);
  });

  it('takes the first click on a report that has just appeared', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const win = await openTray();
    await win.settle('pendingReports', [error]);
    button('Reportar…').click();
    expect(win.argsFor('openReport')).toEqual([['e1']]);
  });

  it('ignores the second click of a double click, on the report it uncovers', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const win = await openTray();
    await win.settle('pendingReports', [assistant, error]);
    now.mockReturnValue(5_000);
    button('Descartar el reporte').click();
    await win.push('onPendingReports', [error]);
    now.mockReturnValue(5_100);
    button('Descartar el reporte').click();
    button('Reportar…').click();
    expect(win.argsFor('dismissReport')).toEqual([['a1']]);
    expect(win.argsFor('openReport')).toEqual([]);
    now.mockReturnValue(5_600);
    button('Descartar el reporte').click();
    expect(win.argsFor('dismissReport')).toEqual([['a1'], ['e1']]);
  });

  it('follows what main pushes, over an older first read', async () => {
    const win = await openTray();
    await win.push('onPendingReports', [error]);
    await win.settle('pendingReports', []);
    expect(text()).toContain('DevBar ha detectado un error');
    await win.push('onPendingReports', []);
    expect(strip().hidden).toBe(true);
  });
});
