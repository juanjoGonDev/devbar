import { describe, expect, it } from 'vitest';
import { registerTerminalIpc } from '../src/main/ipc/terminal-ipc.js';
import { recordingIpc } from './helpers/main-fakes.js';

function harness() {
  const ipc = recordingIpc();
  const LOGS = { logs: true };
  const writes: [string, unknown][] = [];
  const sizes: [string, unknown, unknown][] = [];
  const opened: string[] = [];
  registerTerminalIpc(ipc, {
    processManager: {
      terminal: {
        snapshot: (id) => ({
          interactive: id === 'cmd:g1:web',
          live: true,
          data: 'hi',
          run: 1,
          end: 2,
          cols: 120,
          rows: 30,
        }),
        write: (id, data) => {
          writes.push([id, data]);
          return true;
        },
        resize: (id, cols, rows) => {
          sizes.push([id, cols, rows]);
          return true;
        },
      },
    },
    logWindows: { isLogsWindowSender: (sender) => sender === LOGS },
    openExternal: (url) => opened.push(url),
  });
  return { ipc, LOGS, writes, sizes, opened };
}

describe('src/main/ipc/terminal-ipc.ts', () => {
  it('registers the terminal channels', () => {
    expect(harness().ipc.channels()).toEqual([
      'terminal:snapshot',
      'terminal:write',
      'terminal:openLink',
      'terminal:resize',
    ]);
  });

  it('hands out a snapshot for a validated process id', () => {
    const h = harness();
    expect(h.ipc.invoke('terminal:snapshot', 'cmd:g1:web')).toMatchObject({
      interactive: true,
      data: 'hi',
    });
    expect(() => h.ipc.invoke('terminal:snapshot', 7)).toThrow();
  });

  it('writes keystrokes only from a logs window', () => {
    const h = harness();
    expect(h.ipc.invoke('terminal:write', 'cmd:g1:web', 'y\r')).toEqual({
      ok: false,
    });
    expect(
      h.ipc.invokeFrom(h.LOGS, 'terminal:write', 'cmd:g1:web', 'y\r'),
    ).toEqual({ ok: true });
    expect(h.writes).toEqual([['cmd:g1:web', 'y\r']]);
  });

  it('refuses input that is not text or is oversized', () => {
    const h = harness();
    expect(
      h.ipc.invokeFrom(h.LOGS, 'terminal:write', 'cmd:g1:web', { a: 1 }),
    ).toEqual({ ok: false });
    expect(
      h.ipc.invokeFrom(
        h.LOGS,
        'terminal:write',
        'cmd:g1:web',
        'x'.repeat(64 * 1024 + 1),
      ),
    ).toEqual({ ok: false });
    expect(h.writes).toEqual([]);
  });

  it('resizes only from a logs window', () => {
    const h = harness();
    expect(h.ipc.invoke('terminal:resize', 'cmd:g1:web', 80, 24)).toEqual({
      ok: false,
    });
    expect(
      h.ipc.invokeFrom(h.LOGS, 'terminal:resize', 'cmd:g1:web', 80, 24),
    ).toEqual({ ok: true });
    expect(h.sizes).toEqual([['cmd:g1:web', 80, 24]]);
  });

  it('opens web links from a logs window only, local http included', () => {
    const h = harness();
    expect(h.ipc.invoke('terminal:openLink', 'http://localhost:5173')).toEqual({
      ok: false,
    });
    for (const url of ['http://localhost:5173', 'https://example.com'])
      expect(h.ipc.invokeFrom(h.LOGS, 'terminal:openLink', url)).toEqual({
        ok: true,
      });
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'nope', 7])
      expect(h.ipc.invokeFrom(h.LOGS, 'terminal:openLink', url)).toEqual({
        ok: false,
      });
    expect(h.opened).toEqual(['http://localhost:5173', 'https://example.com']);
  });
});
