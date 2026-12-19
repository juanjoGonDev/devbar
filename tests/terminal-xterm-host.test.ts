import { beforeEach, describe, expect, it, vi } from 'vitest';

interface HostState {
  terminals: FakeTerminal[];
  proposed: { cols: number; rows: number } | undefined;
  fits: number;
}

const state = vi.hoisted((): HostState => ({
  terminals: [],
  proposed: { cols: 100, rows: 40 },
  fits: 0,
}));

interface FakeTerminal {
  options: Record<string, unknown>;
  cols: number;
  rows: number;
  written: string[];
  resets: number;
  focused: number;
  disposed: boolean;
  opened: unknown;
  addons: unknown[];
  input: ((data: string) => void) | null;
  inputDisposed: boolean;
  keys: ((event: Partial<KeyboardEvent>) => boolean) | null;
  selection: string;
  pending: (() => void)[];
}

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    readonly fake: FakeTerminal;
    constructor(options: Record<string, unknown>) {
      this.fake = {
        options: { ...options },
        cols: 80,
        rows: 24,
        written: [],
        resets: 0,
        focused: 0,
        disposed: false,
        opened: null,
        addons: [],
        input: null,
        inputDisposed: false,
        keys: null,
        selection: '',
        pending: [],
      };
      state.terminals.push(this.fake);
    }
    get options() {
      return this.fake.options;
    }
    get cols() {
      return this.fake.cols;
    }
    get rows() {
      return this.fake.rows;
    }
    loadAddon(addon: { terminal?: FakeTerminal }) {
      addon.terminal = this.fake;
      this.fake.addons.push(addon);
    }
    open(element: unknown) {
      this.fake.opened = element;
    }
    attachCustomKeyEventHandler(
      handler: (event: Partial<KeyboardEvent>) => boolean,
    ) {
      this.fake.keys = handler;
    }
    hasSelection() {
      return this.fake.selection !== '';
    }
    getSelection() {
      return this.fake.selection;
    }
    onData(listener: (data: string) => void) {
      this.fake.input = listener;
      return {
        dispose: () => {
          this.fake.inputDisposed = true;
        },
      };
    }
    write(data: string, done?: () => void) {
      this.fake.written.push(data);
      if (done) this.fake.pending.push(done);
    }
    reset() {
      this.fake.resets += 1;
    }
    focus() {
      this.fake.focused += 1;
    }
    dispose() {
      this.fake.disposed = true;
    }
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    terminal?: FakeTerminal;
    proposeDimensions() {
      return state.proposed;
    }
    fit() {
      state.fits += 1;
      if (this.terminal && state.proposed) {
        this.terminal.cols = state.proposed.cols;
        this.terminal.rows = state.proposed.rows;
      }
    }
  },
}));

const { keyVerdict, mountTerminal } =
  await import('../renderer/terminal/xterm-host.js');

describe('renderer/terminal/xterm-host.ts', () => {
  beforeEach(() => {
    state.terminals.length = 0;
    state.proposed = { cols: 100, rows: 40 };
    state.fits = 0;
  });

  it('opens a terminal in the element and forwards what is typed', () => {
    const typed: string[] = [];
    const element = { id: 'terminal' } as unknown as HTMLElement;
    const host = mountTerminal(element, {
      onInput: (d) => typed.push(d),
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    const fake = state.terminals[0];
    expect(fake?.opened).toBe(element);
    expect(fake?.addons).toHaveLength(1);
    fake?.input?.('a');
    host.setInputEnabled(false);
    fake?.input?.('b');
    expect(fake?.options.disableStdin).toBe(true);
    host.setInputEnabled(true);
    fake?.input?.('c');
    expect(typed).toEqual(['a', 'c']);
  });

  it('gives up the keyboard on F6 and keeps every other key', () => {
    let left = 0;
    mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => (left += 1),
      onLink: () => undefined,
      platform: 'linux',
    });
    const keys = state.terminals[0]?.keys;
    expect(keys?.({ key: 'Tab', type: 'keydown' })).toBe(true);
    expect(keys?.({ key: 'F6', type: 'keydown' })).toBe(false);
    expect(keys?.({ key: 'F6', type: 'keyup' })).toBe(false);
    expect(left).toBe(1);
  });

  it('copies and pastes with Ctrl on Windows and Linux instead of sending control keys', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: (text: string) => (copied.push(text), Promise.resolve()),
        },
      },
    });
    mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'win32',
    });
    const fake = state.terminals[0];
    const keys = fake?.keys;
    const ctrl = {
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    };
    expect(keys?.({ ...ctrl, key: 'c', type: 'keydown' })).toBe(true);
    if (fake) fake.selection = 'npm ERR!';
    expect(keys?.({ ...ctrl, key: 'c', type: 'keydown' })).toBe(false);
    expect(keys?.({ ...ctrl, key: 'v', type: 'keydown' })).toBe(false);
    await Promise.resolve();
    expect(copied).toEqual(['npm ERR!']);
  });

  it('decides which keys stay with the program', () => {
    const ctrl = {
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    };
    expect(
      keyVerdict({ ...ctrl, key: 'c', type: 'keydown' }, 'linux', false),
    ).toBe('terminal');
    expect(
      keyVerdict(
        { ...ctrl, key: 'C', shiftKey: true, type: 'keydown' },
        'linux',
        false,
      ),
    ).toBe('copy');
    expect(
      keyVerdict({ ...ctrl, key: 'c', type: 'keydown' }, 'darwin', true),
    ).toBe('terminal');
    expect(
      keyVerdict(
        { ...ctrl, key: 'v', altKey: true, type: 'keydown' },
        'linux',
        false,
      ),
    ).toBe('terminal');
    expect(
      keyVerdict(
        { ...ctrl, key: 'F6', ctrlKey: false, type: 'keydown' },
        'darwin',
        false,
      ),
    ).toBe('leave');
  });

  it('turns on screen reader support and tells xterm about ConPTY on Windows', () => {
    mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'win32',
      windowsBuild: 22631,
    });
    expect(state.terminals[0]?.options).toMatchObject({
      screenReaderMode: true,
      windowsPty: { backend: 'conpty', buildNumber: 22631 },
    });
    mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    expect(state.terminals[1]?.options.windowsPty).toBeUndefined();
  });

  it('writes, resets, focuses and disposes the terminal', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    const fake = state.terminals[0];
    host.write('hi');
    host.reset();
    host.focus();
    host.dispose();
    expect(fake?.written).toEqual(['hi', '\x1bc']);
    expect(fake?.focused).toBe(1);
    expect(fake?.disposed).toBe(true);
    expect(fake?.inputDisposed).toBe(true);
  });

  it('fits to the element and reports the size it settled on', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    expect(host.fit()).toEqual({ cols: 100, rows: 40 });
    expect(state.fits).toBe(1);
  });

  it('reports no size while the element cannot be measured', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    state.proposed = undefined;
    expect(host.fit()).toBeNull();
    state.proposed = { cols: Number.NaN, rows: 10 };
    expect(host.fit()).toBeNull();
    expect(state.fits).toBe(0);
  });

  it('never sends the replies xterm gives to queries in replayed history', () => {
    const typed: string[] = [];
    const host = mountTerminal({} as HTMLElement, {
      onInput: (d) => typed.push(d),
      onLeave: () => undefined,
      onLink: () => undefined,
      platform: 'linux',
    });
    const fake = state.terminals[0];
    host.replay('\x1b[6n');
    fake?.input?.('\x1b[12;1R');
    expect(fake?.written).toEqual(['\x1b[6n']);
    for (const done of fake?.pending.splice(0) ?? []) done();
    fake?.input?.('a');
    expect(typed).toEqual(['a']);
  });

  it('opens links from program output in the browser, never inside DevBar', () => {
    const links: string[] = [];
    mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
      onLink: (uri) => links.push(uri),
      platform: 'linux',
    });
    const handler = state.terminals[0]?.options.linkHandler as {
      activate: (event: unknown, uri: string) => void;
      allowNonHttpProtocols: boolean;
    };
    handler.activate({}, 'https://example.com');
    expect(links).toEqual(['https://example.com']);
    expect(handler.allowNonHttpProtocols).toBe(false);
  });
});
