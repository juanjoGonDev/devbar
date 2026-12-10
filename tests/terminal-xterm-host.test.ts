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
  keys: ((event: { key: string; type: string }) => boolean) | null;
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
      handler: (event: { key: string; type: string }) => boolean,
    ) {
      this.fake.keys = handler;
    }
    onData(listener: (data: string) => void) {
      this.fake.input = listener;
      return {
        dispose: () => {
          this.fake.inputDisposed = true;
        },
      };
    }
    write(data: string) {
      this.fake.written.push(data);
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

const { mountTerminal } = await import('../renderer/terminal/xterm-host.js');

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
    });
    const keys = state.terminals[0]?.keys;
    expect(keys?.({ key: 'Tab', type: 'keydown' })).toBe(true);
    expect(keys?.({ key: 'F6', type: 'keydown' })).toBe(false);
    expect(keys?.({ key: 'F6', type: 'keyup' })).toBe(false);
    expect(left).toBe(1);
  });

  it('writes, resets, focuses and disposes the terminal', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
    });
    const fake = state.terminals[0];
    host.write('hi');
    host.reset();
    host.focus();
    host.dispose();
    expect(fake?.written).toEqual(['hi']);
    expect(fake?.resets).toBe(1);
    expect(fake?.focused).toBe(1);
    expect(fake?.disposed).toBe(true);
    expect(fake?.inputDisposed).toBe(true);
  });

  it('fits to the element and reports the size it settled on', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
    });
    expect(host.fit()).toEqual({ cols: 100, rows: 40 });
    expect(state.fits).toBe(1);
  });

  it('reports no size while the element cannot be measured', () => {
    const host = mountTerminal({} as HTMLElement, {
      onInput: () => undefined,
      onLeave: () => undefined,
    });
    state.proposed = undefined;
    expect(host.fit()).toBeNull();
    state.proposed = { cols: Number.NaN, rows: 10 };
    expect(host.fit()).toBeNull();
    expect(state.fits).toBe(0);
  });
});
