import type {
  TerminalChunk,
  TerminalSnapshot,
} from '../../src/ipc-contract/terminal-api.js';
import type {
  TerminalHost,
  TerminalHostOptions,
} from '../terminal/xterm-host.js';

export interface WatchedRun {
  id: string;
  startedAt: number | null;
  running: boolean;
}

interface TerminalViewApi {
  getTerminal(processId: string): Promise<TerminalSnapshot>;
  writeTerminal(processId: string, data: string): Promise<unknown>;
  openTerminalLink(url: string): Promise<unknown>;
  resizeTerminal(
    processId: string,
    cols: number,
    rows: number,
  ): Promise<unknown>;
}

export interface TerminalViewDeps {
  button: HTMLButtonElement;
  container: HTMLElement;
  api: TerminalViewApi;
  mount: (element: HTMLElement, options: TerminalHostOptions) => TerminalHost;
  watched: () => WatchedRun | null;
  hasFocus: () => boolean;
  system: { platform: string; windowsBuild?: number };
  readPreference: () => boolean;
  writePreference: (terminal: boolean) => void;
  onModeChange: (terminal: boolean) => void;
}

export interface TerminalView {
  sync(): void;
  receive(chunk: TerminalChunk): void;
  toggle(): void;
  prefer(id: string): void;
  refit(): void;
  focused(): void;
  isActive(): boolean;
}

interface Loaded {
  id: string;
  startedAt: number | null;
  interactive: boolean;
  live: boolean;
  end: number;
  run: number;
}

export function systemOf(
  platform: string,
  version: unknown,
): { platform: string; windowsBuild?: number } {
  const build =
    typeof version === 'string' ? Number(version.split('.')[2]) : Number.NaN;
  return platform === 'win32' && Number.isInteger(build) && build > 0
    ? { platform, windowsBuild: build }
    : { platform };
}

const INPUT_PIECE = 32 * 1024;

const NO_TERMINAL: TerminalSnapshot = {
  interactive: false,
  live: false,
  data: '',
  end: 0,
  run: 0,
  cols: 0,
  rows: 0,
};

async function readSnapshot(
  api: TerminalViewApi,
  id: string,
): Promise<TerminalSnapshot> {
  try {
    const snapshot: unknown = await api.getTerminal(id);
    return snapshot && typeof snapshot === 'object'
      ? (snapshot as TerminalSnapshot)
      : NO_TERMINAL;
  } catch {
    return NO_TERMINAL;
  }
}

export function createTerminalView(deps: TerminalViewDeps): TerminalView {
  let wanted = deps.readPreference();
  let forced: string | null = null;
  let loaded: Loaded | null = null;
  let loading: WatchedRun | null = null;
  let token = 0;
  let host: TerminalHost | null = null;
  let size: { cols: number; rows: number } | null = null;
  const held: TerminalChunk[] = [];

  const active = (): boolean =>
    loaded !== null &&
    (wanted || loaded.id === forced) &&
    loaded.interactive &&
    loading === null;

  let sending: Promise<unknown> = Promise.resolve();
  let refocus = false;

  function send(id: string, data: string): void {
    for (let at = 0; at < data.length; at += INPUT_PIECE) {
      const piece = data.slice(at, at + INPUT_PIECE);
      sending = sending.then(
        () => deps.api.writeTerminal(id, piece),
        () => deps.api.writeTerminal(id, piece),
      );
    }
  }

  function ensureHost(): TerminalHost {
    host ??= deps.mount(deps.container, {
      onInput: (data) => {
        if (loaded?.live) send(loaded.id, data);
      },
      onLeave: () => deps.button.focus(),
      onLink: (uri) => void deps.api.openTerminalLink(uri),
      ...deps.system,
    });
    return host;
  }

  function render(): void {
    const interactive = loaded?.interactive === true && loading === null;
    deps.button.hidden = !interactive;
    deps.button.setAttribute('aria-pressed', String(active()));
    deps.container.hidden = !active();
    deps.onModeChange(active());
    if (!active()) return;
    refit();
  }

  function refit(): void {
    if (!active() || !host || !loaded) return;
    const next = host.fit();
    if (!next || !loaded.live || !deps.hasFocus()) return;
    if (size && size.cols === next.cols && size.rows === next.rows) return;
    size = next;
    void deps.api.resizeTerminal(loaded.id, next.cols, next.rows);
  }

  function append(chunk: TerminalChunk): void {
    if (!loaded || chunk.id !== loaded.id) return;
    const start = chunk.end - chunk.data.length;
    const newer = chunk.run > loaded.run;
    const gap = chunk.run === loaded.run && start > loaded.end;
    if (newer || gap) {
      const run = deps.watched();
      if (run?.id === chunk.id) void load(run);
      return;
    }
    if (chunk.run !== loaded.run || chunk.end <= loaded.end) return;
    const fresh = chunk.data.slice(loaded.end - start);
    loaded.end = chunk.end;
    host?.write(fresh);
  }

  async function load(run: WatchedRun): Promise<void> {
    const mine = ++token;
    if (run.id !== forced) forced = null;
    refocus ||= deps.container.contains(document.activeElement);
    loading = run;
    held.length = 0;
    render();
    const snapshot = await readSnapshot(deps.api, run.id);
    if (mine !== token) return;
    loading = null;
    loaded = {
      id: run.id,
      startedAt: run.startedAt,
      interactive: snapshot.interactive,
      live: snapshot.live,
      end: snapshot.end,
      run: snapshot.run,
    };
    size = null;
    if (snapshot.interactive) {
      const terminal = ensureHost();
      terminal.reset();
      terminal.setInputEnabled(snapshot.live);
      terminal.replay(snapshot.data);
      for (const chunk of held.splice(0)) append(chunk);
    }
    render();
    if (refocus && active()) host?.focus();
    refocus = false;
  }

  function sync(): void {
    const run = deps.watched();
    const current = loading ?? loaded;
    if (!run) {
      token++;
      loading = null;
      loaded = null;
      held.length = 0;
      render();
      return;
    }
    if (
      current &&
      current.id === run.id &&
      current.startedAt === run.startedAt
    ) {
      if (loaded && loaded.live && !run.running) {
        loaded.live = false;
        host?.setInputEnabled(false);
      }
      return;
    }
    void load(run);
  }

  return {
    sync,
    receive(chunk) {
      if (loading) {
        if (chunk.id === loading.id) held.push(chunk);
        return;
      }
      append(chunk);
    },
    toggle() {
      if (!loaded?.interactive) return;
      wanted = !active();
      forced = null;
      deps.writePreference(wanted);
      render();
      if (active()) host?.focus();
    },
    prefer(id) {
      if (deps.watched()?.id !== id) return;
      forced = id;
      refocus = loading !== null;
      render();
      if (active()) host?.focus();
    },
    refit,
    focused() {
      size = null;
      refit();
    },
    isActive: active,
  };
}
