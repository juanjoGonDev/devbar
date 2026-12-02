import { describe, expect, it } from 'vitest';
import {
  registerWindowIpc,
  type WindowIpcDeps,
} from '../src/main/ipc/window-ipc.js';
import { makeCommand, makeGroup, recordingIpc } from './helpers/main-fakes.js';
import type { Group } from '../src/domain-types.js';
import type { Rect } from '../src/main/window-geometry.js';

function harness(groups: Group[] = [], overrides: Partial<WindowIpcDeps> = {}) {
  const calls: string[] = [];
  const popoverSize: [number, number][] = [];
  const popoverMoves: Rect[] = [];
  let popoverBounds: Rect = { x: 0, y: 25, width: 410, height: 500 };
  let workArea: Rect = { x: 0, y: 25, width: 1440, height: 875 };
  let iconBounds: Rect | null = null;
  const workAreaLookups: Rect[] = [];
  let hasPopover = true;
  let popoverDestroyed = false;
  let silencedFound = true;
  let messageResponse = 2;
  let pinnedBounds: Rect | null = null;
  let pinned = false;
  let programmaticDepth = 0;
  const programmaticMoves: Rect[] = [];
  const ipc = recordingIpc();
  registerWindowIpc(ipc, {
    configStore: { getGroup: (id) => groups.find((g) => g.id === id) ?? null },
    appWindows: {
      ensureConfigWindow: (options) =>
        calls.push(`config:${options?.goto ?? ''}`),
      confirmCloseConfig: () => calls.push('confirmCloseConfig'),
      ensureSilencedWindow: (g, c) => {
        calls.push(`silenced:${g}:${c}`);
        return silencedFound ? {} : null;
      },
    },
    logWindows: {
      ensureLogsWindow: (processId, options) => {
        calls.push(`logs:${processId}:${JSON.stringify(options ?? {})}`);
        return {};
      },
      ensureLogsScopeWindow: (scope, groupId, level) => {
        calls.push(`scope:${scope}:${groupId}:${level}`);
        return {};
      },
    },
    notifications: {
      showBannerNotification: (title, body) =>
        calls.push(`banner:${title}:${body}`),
      closeNotificationWindow: () => calls.push('closeBanner'),
      runNotificationAction: (action) => calls.push(`action:${action}`),
    },
    trayHost: {
      hideIfVisible: () => calls.push('hideIfVisible'),
      hide: () => calls.push('hide'),
      popover: () =>
        hasPopover
          ? {
              isDestroyed: () => popoverDestroyed,
              getBounds: () => {
                if (popoverDestroyed)
                  throw new Error('Object has been destroyed');
                return popoverBounds;
              },
              setBounds: (rect) => {
                popoverMoves.push(rect);
                popoverSize.push([rect.width, rect.height]);
                if (programmaticDepth > 0) programmaticMoves.push(rect);
              },
            }
          : null,
      workAreaFor: (rect) => {
        workAreaLookups.push(rect);
        return workArea;
      },
      trayIconBounds: () => iconBounds,
      pinned: {
        autoHeightBounds: () => pinnedBounds,
        programmatic: (apply) => {
          programmaticDepth++;
          try {
            apply();
          } finally {
            programmaticDepth--;
          }
        },
        isPinned: () => pinned,
        reset: () => {
          calls.push('resetPinned');
          pinned = false;
        },
      },
    },
    showMessageBoxForSender: () =>
      Promise.resolve({ response: messageResponse }),
    ...overrides,
  });
  return {
    ipc,
    calls,
    popoverSize,
    popoverMoves,
    setBounds: (height: number) => {
      popoverBounds = { ...popoverBounds, height };
    },
    workAreaLookups,
    setIcon: (rect: Rect) => {
      iconBounds = rect;
    },
    placePopover: (bounds: Rect, area: Rect) => {
      popoverBounds = bounds;
      workArea = area;
    },
    dropPopover: () => {
      hasPopover = false;
    },
    destroyPopover: () => {
      popoverDestroyed = true;
    },
    programmaticMoves,
    pinAt: (bounds: Rect | null) => {
      pinnedBounds = bounds;
      pinned = bounds !== null;
    },
    dropSilenced: () => {
      silencedFound = false;
    },
    setResponse: (value: number) => {
      messageResponse = value;
    },
  };
}

describe('src/main/ipc/window-ipc.ts', () => {
  describe('registration', () => {
    it('claims every window channel', () => {
      expect(harness().ipc.channels()).toEqual([
        'window:openConfig',
        'window:openReport',
        'window:openConfigChangelog',
        'window:hideTray',
        'tray:setHeight',
        'tray:pinnedState',
        'tray:resetPosition',
        'window:openLogs',
        'window:openSilenced',
        'silenced:getForCommand',
        'notifications:test',
        'notification:dismiss',
        'notification:action',
        'config:confirmDirty',
        'window:confirmCloseConfig',
      ]);
    });
  });

  describe('opening windows', () => {
    it('opens config and hides the popover behind it', () => {
      const h = harness();
      expect(h.ipc.invoke('window:openConfig')).toEqual({ ok: true });
      expect(h.calls).toEqual(['config:', 'hideIfVisible']);
    });

    it('opens config on the section the tray asks for', () => {
      const h = harness();
      expect(h.ipc.invoke('window:openConfig', 'workflows')).toEqual({
        ok: true,
      });
      h.ipc.invoke('window:openConfig', 'groups');
      expect(h.calls).toEqual([
        'config:workflows',
        'hideIfVisible',
        'config:groups',
        'hideIfVisible',
      ]);
    });

    it('refuses a section it does not know, opening nothing', () => {
      const h = harness();
      expect(() =>
        h.ipc.invoke('window:openConfig', 'about-changelog'),
      ).toThrow(/section/);
      expect(() => h.ipc.invoke('window:openConfig', 42)).toThrow(/section/);
      expect(h.calls).toEqual([]);
    });

    it("opens config on a notice's report, and nothing for another id", () => {
      const h = harness();
      expect(h.ipc.invoke('window:openReport', 'a1')).toEqual({ ok: true });
      h.ipc.invoke('window:openReport', '../x');
      expect(h.calls).toEqual(['config:report:a1', 'hideIfVisible']);
    });

    it('deep-links the version chip straight to the changelog', () => {
      const h = harness();
      h.ipc.invoke('window:openConfigChangelog');
      expect(h.calls[0]).toBe('config:about-changelog');
    });

    it('hides the popover unconditionally when asked to', () => {
      const h = harness();
      expect(h.ipc.invoke('window:hideTray')).toEqual({ ok: true });
      expect(h.calls).toEqual(['hide']);
    });
  });

  describe('tray:setHeight', () => {
    it('resizes the popover to fit the measured content', () => {
      const h = harness();
      expect(h.ipc.invoke('tray:setHeight', 600)).toEqual({
        ok: true,
        applied: 604,
      });
      expect(h.popoverSize).toEqual([[410, 604]]);
    });

    it('does not resize when the height already matches', () => {
      const h = harness();
      h.setBounds(604);
      expect(h.ipc.invoke('tray:setHeight', 600)).toEqual({
        ok: true,
        applied: 604,
      });
      expect(h.popoverSize).toEqual([]);
    });

    it('grows upward while open above a bottom taskbar', () => {
      // The Windows report: the popover sits on the taskbar, so a taller one
      // has to move up — growing in place pushed it behind the taskbar.
      const h = harness();
      h.placePopover(
        { x: 1500, y: 540, width: 410, height: 500 },
        { x: 0, y: 0, width: 1920, height: 1040 },
      );
      h.ipc.invoke('tray:setHeight', 696);
      expect(h.popoverMoves).toEqual([
        { x: 1500, y: 340, width: 410, height: 700 },
      ]);
    });

    it('caps the height to the work area the popover is on', () => {
      const h = harness();
      expect(h.ipc.invoke('tray:setHeight', 5000)).toEqual({
        ok: true,
        applied: 795,
      });
    });

    it('caps against the display the tray icon is on', () => {
      const h = harness();
      const icon = { x: 3400, y: 1045, width: 24, height: 30 };
      h.setIcon(icon);
      h.ipc.invoke('tray:setHeight', 300);
      expect(h.workAreaLookups).toEqual([icon]);
    });

    it("falls back to the popover's display without icon bounds", () => {
      const h = harness();
      h.ipc.invoke('tray:setHeight', 300);
      expect(h.workAreaLookups).toEqual([
        { x: 0, y: 25, width: 410, height: 500 },
      ]);
    });

    it('reports failure with no popover on screen', () => {
      const h = harness();
      h.dropPopover();
      expect(h.ipc.invoke('tray:setHeight', 600)).toEqual({ ok: false });
    });

    it('treats a destroyed popover as gone rather than measuring it', () => {
      // menubar keeps handing back its `window` after Electron destroyed it;
      // calling getBounds() on that throws inside the IPC handler.
      const h = harness();
      h.destroyPopover();
      expect(h.ipc.invoke('tray:setHeight', 600)).toEqual({ ok: false });
    });

    it('marks its own resize as programmatic, so it never pins the popover', () => {
      const h = harness();
      h.ipc.invoke('tray:setHeight', 600);
      expect(h.programmaticMoves).toHaveLength(1);
    });

    it('applies the pinned bounds instead of the tray-anchored ones', () => {
      const h = harness();
      h.pinAt({ x: 300, y: 100, width: 460, height: 320 });
      expect(h.ipc.invoke('tray:setHeight', 316)).toEqual({
        ok: true,
        applied: 320,
      });
      expect(h.popoverMoves).toEqual([
        { x: 300, y: 100, width: 460, height: 320 },
      ]);
    });

    it('rejects a non-numeric height', () => {
      const h = harness();
      expect(() => h.ipc.invoke('tray:setHeight', 'tall')).toThrow(TypeError);
    });
  });

  describe('pinned popover', () => {
    it('tells the renderer whether the popover is pinned', () => {
      const h = harness();
      expect(h.ipc.invoke('tray:pinnedState')).toEqual({ pinned: false });
      h.pinAt({ x: 300, y: 100, width: 460, height: 320 });
      expect(h.ipc.invoke('tray:pinnedState')).toEqual({ pinned: true });
    });

    it('puts the popover back by the tray icon on request', () => {
      const h = harness();
      h.pinAt({ x: 300, y: 100, width: 460, height: 320 });
      expect(h.ipc.invoke('tray:resetPosition')).toEqual({ ok: true });
      expect(h.calls).toEqual(['resetPinned']);
      expect(h.ipc.invoke('tray:pinnedState')).toEqual({ pinned: false });
    });
  });

  describe('window:openLogs', () => {
    it('accepts a bare process id', () => {
      const h = harness();
      expect(h.ipc.invoke('window:openLogs', 'cmd:g1:c1')).toEqual({
        ok: true,
      });
      expect(h.calls[0]).toBe('logs:cmd:g1:c1:{}');
    });

    it('carries the filter, level and detached flag', () => {
      const h = harness();
      h.ipc.invoke('window:openLogs', {
        processId: 'cmd:g1:c1',
        filter: 'EADDR',
        level: 'error',
        detached: true,
      });
      expect(h.calls[0]).toBe(
        'logs:cmd:g1:c1:{"filter":"EADDR","detached":true,"level":"error"}',
      );
    });

    it('drops a level the contract does not define', () => {
      const h = harness();
      h.ipc.invoke('window:openLogs', {
        processId: 'cmd:g1:c1',
        level: 'debug',
      });
      expect(h.calls[0]).toBe('logs:cmd:g1:c1:{}');
    });

    it('opens the telemetry scope with no group', () => {
      const h = harness();
      h.ipc.invoke('window:openLogs', { scope: 'all' });
      expect(h.calls[0]).toBe('scope:all:null:null');
    });

    it('opens a group scope filtered by level', () => {
      const h = harness();
      h.ipc.invoke('window:openLogs', {
        scope: 'group',
        groupId: 'g1',
        level: 'warn',
      });
      expect(h.calls[0]).toBe('scope:group:g1:warn');
    });

    it('treats an unknown scope as the whole telemetry view', () => {
      const h = harness();
      h.ipc.invoke('window:openLogs', { scope: 'nonsense' });
      expect(h.calls[0]).toBe('scope:all:null:null');
    });
  });

  describe('silenced patterns', () => {
    it('opens the editor for a live command', () => {
      const h = harness();
      expect(
        h.ipc.invoke('window:openSilenced', { groupId: 'g1', commandId: 'c1' }),
      ).toEqual({ ok: true });
    });

    it('reports a command that is gone', () => {
      const h = harness();
      h.dropSilenced();
      expect(
        h.ipc.invoke('window:openSilenced', { groupId: 'g1', commandId: 'c1' }),
      ).toEqual({ ok: false, error: 'command not found' });
    });

    it('serves the editor its group and command', () => {
      const h = harness([
        makeGroup({
          commands: [
            makeCommand({
              id: 'c1',
              name: 'web',
              silencedPatterns: { warn: ['EADDR'], error: [] },
            }),
          ],
        }),
      ]);
      expect(
        h.ipc.invoke('silenced:getForCommand', {
          groupId: 'g1',
          commandId: 'c1',
        }),
      ).toEqual({
        ok: true,
        group: { id: 'g1', name: 'API' },
        command: {
          id: 'c1',
          name: 'web',
          silencedPatterns: { warn: ['EADDR'], error: [] },
        },
      });
    });

    it('reports a missing group or command', () => {
      const h = harness([makeGroup()]);
      expect(
        h.ipc.invoke('silenced:getForCommand', {
          groupId: 'g1',
          commandId: 'c1',
        }),
      ).toEqual({ ok: false, error: 'command not found' });
      expect(
        h.ipc.invoke('silenced:getForCommand', {
          groupId: 'ghost',
          commandId: 'c1',
        }),
      ).toEqual({ ok: false, error: 'command not found' });
    });
  });

  describe('notifications', () => {
    it('shows the test banner ungated', () => {
      const h = harness();
      expect(h.ipc.invoke('notifications:test')).toEqual({ ok: true });
      // Plain text: a native notification cannot use the bundled icon font,
      // and an emoji would depend on the OS emoji font again.
      expect(h.calls[0]).toBe('banner:DevBar:Notificación de prueba');
    });

    it('dismisses the current banner', () => {
      const h = harness();
      expect(h.ipc.invoke('notification:dismiss')).toEqual({ ok: true });
      expect(h.calls).toEqual(['closeBanner']);
    });

    it('runs a CTA and then dismisses', () => {
      const h = harness();
      expect(h.ipc.invoke('notification:action', 'open-about')).toEqual({
        ok: true,
      });
      expect(h.calls).toEqual(['action:open-about', 'closeBanner']);
    });
  });

  describe('config:confirmDirty', () => {
    it('maps each button to its choice', async () => {
      const h = harness();
      h.setResponse(2);
      await expect(
        h.ipc.invoke('config:confirmDirty', { context: 'window-close' }),
      ).resolves.toEqual({ choice: 'save' });
      h.setResponse(1);
      await expect(
        h.ipc.invoke('config:confirmDirty', { context: 'group-switch' }),
      ).resolves.toEqual({ choice: 'discard' });
      h.setResponse(0);
      await expect(
        h.ipc.invoke('config:confirmDirty', { context: 'window-close' }),
      ).resolves.toEqual({ choice: 'cancel' });
    });

    it('cancels when the dialog cannot be shown', async () => {
      const h = harness([], {
        showMessageBoxForSender: () => Promise.reject(new Error('no window')),
      });
      await expect(
        h.ipc.invoke('config:confirmDirty', { context: 'window-close' }),
      ).resolves.toEqual({ choice: 'cancel' });
    });
  });

  describe('window:confirmCloseConfig', () => {
    it('really closes the config window', () => {
      const h = harness();
      expect(h.ipc.invoke('window:confirmCloseConfig')).toEqual({ ok: true });
      expect(h.calls).toEqual(['confirmCloseConfig']);
    });
  });
});
