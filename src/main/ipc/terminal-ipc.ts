import type { IpcMainInvokeEvent } from 'electron';
import { ipcString, type IpcRegistrar } from '../ipc-validators.js';
import type { TerminalSnapshot } from '../../ipc-contract/terminal-api.js';

export interface TerminalIpcDeps {
  processManager: {
    terminal: {
      snapshot: (id: string) => TerminalSnapshot;
      write: (id: string, data: unknown) => boolean;
      resize: (id: string, cols: unknown, rows: unknown) => boolean;
    };
  };
  logWindows: {
    isLogsWindowSender: (sender: unknown) => boolean;
  };
  openExternal: (url: string) => void;
}

const MAX_INPUT = 64 * 1024;
const MAX_LINK = 2048;
const LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

function webLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_LINK) return null;
  try {
    return LINK_PROTOCOLS.has(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}

export function registerTerminalIpc(
  ipc: IpcRegistrar,
  deps: TerminalIpcDeps,
): void {
  const { terminal } = deps.processManager;
  const trusted = (event: IpcMainInvokeEvent): boolean =>
    deps.logWindows.isLogsWindowSender(event.sender);

  ipc.handle(
    'terminal:snapshot',
    (_event: IpcMainInvokeEvent, rawId: unknown): TerminalSnapshot =>
      terminal.snapshot(ipcString(rawId, 'processId')),
  );

  ipc.handle(
    'terminal:write',
    (event: IpcMainInvokeEvent, rawId: unknown, data: unknown) => {
      const id = ipcString(rawId, 'processId');
      if (
        !trusted(event) ||
        typeof data !== 'string' ||
        data.length > MAX_INPUT
      )
        return { ok: false };
      return { ok: terminal.write(id, data) };
    },
  );

  ipc.handle(
    'terminal:openLink',
    (event: IpcMainInvokeEvent, rawUrl: unknown) => {
      const url = webLink(rawUrl);
      if (!trusted(event) || !url) return { ok: false };
      deps.openExternal(url);
      return { ok: true };
    },
  );

  ipc.handle(
    'terminal:resize',
    (
      event: IpcMainInvokeEvent,
      rawId: unknown,
      cols: unknown,
      rows: unknown,
    ) => {
      const id = ipcString(rawId, 'processId');
      if (!trusted(event)) return { ok: false };
      return { ok: terminal.resize(id, cols, rows) };
    },
  );
}
