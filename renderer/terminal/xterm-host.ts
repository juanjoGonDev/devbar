import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalHost {
  write(data: string): void;
  replay(data: string): void;
  reset(): void;
  fit(): TerminalSize | null;
  focus(): void;
  setInputEnabled(enabled: boolean): void;
  dispose(): void;
}

export interface TerminalHostOptions {
  onInput: (data: string) => void;
  onLeave: () => void;
  onLink: (uri: string) => void;
  platform: string;
  windowsBuild?: number;
}

interface KeyLike {
  key: string;
  type: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

type KeyVerdict = 'leave' | 'copy' | 'paste' | 'terminal';

export function keyVerdict(
  event: KeyLike,
  platform: string,
  hasSelection: boolean,
): KeyVerdict {
  if (event.key === 'F6') return 'leave';
  if (platform === 'darwin' || !event.ctrlKey || event.altKey || event.metaKey)
    return 'terminal';
  const key = event.key.toLowerCase();
  if (key === 'c' && (event.shiftKey || hasSelection)) return 'copy';
  if (key === 'v') return 'paste';
  return 'terminal';
}

const THEME = {
  background: '#1c1c1e',
  foreground: '#e5e5e7',
  cursor: '#e5e5e7',
  selectionBackground: '#3a5a8c',
};

export function mountTerminal(
  element: HTMLElement,
  options: TerminalHostOptions,
): TerminalHost {
  let inputEnabled = true;
  let replaying = 0;
  const terminal = new Terminal({
    convertEol: false,
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: 12.5,
    scrollback: 5000,
    allowProposedApi: false,
    screenReaderMode: true,
    theme: THEME,
    linkHandler: {
      activate: (_event, uri) => options.onLink(uri),
      allowNonHttpProtocols: false,
    },
    ...(options.platform === 'win32' && options.windowsBuild
      ? {
          windowsPty: {
            backend: 'conpty' as const,
            buildNumber: options.windowsBuild,
          },
        }
      : {}),
  });
  const fitter = new FitAddon();
  terminal.loadAddon(fitter);
  terminal.open(element);
  terminal.attachCustomKeyEventHandler((event) => {
    const verdict = keyVerdict(
      event,
      options.platform,
      terminal.hasSelection(),
    );
    if (verdict === 'terminal') return true;
    if (event.type !== 'keydown') return false;
    if (verdict === 'leave') options.onLeave();
    if (verdict === 'copy' && terminal.hasSelection())
      void navigator.clipboard.writeText(terminal.getSelection());
    return false;
  });
  const input = terminal.onData((data) => {
    if (inputEnabled && replaying === 0) options.onInput(data);
  });
  return {
    write: (data) => terminal.write(data),
    replay: (data) => {
      replaying += 1;
      terminal.write(data, () => {
        replaying -= 1;
      });
    },
    reset: () => terminal.write('\x1bc'),
    fit: () => {
      const size = fitter.proposeDimensions();
      if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows))
        return null;
      fitter.fit();
      return { cols: terminal.cols, rows: terminal.rows };
    },
    focus: () => terminal.focus(),
    setInputEnabled: (enabled) => {
      inputEnabled = enabled;
      terminal.options.disableStdin = !enabled;
      terminal.options.cursorBlink = enabled;
    },
    dispose: () => {
      input.dispose();
      terminal.dispose();
    },
  };
}
