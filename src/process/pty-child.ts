import { EventEmitter } from 'node:events';
import { constants } from 'node:os';
import { PassThrough, Writable } from 'node:stream';

interface PtyDisposable {
  dispose(): void;
}

export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): PtyDisposable;
  onExit(
    listener: (event: { exitCode: number; signal?: number }) => void,
  ): PtyDisposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

export interface PtyModule {
  spawn(
    file: string,
    args: string[] | string,
    options: PtySpawnOptions,
  ): PtyProcess;
}

const PTY_COLS = 120;
const PTY_ROWS = 30;
export const CTRL_C = '\x03';
const BATCH_PROMPT = /\(([A-Z])\/[A-Z]\)\s*\?\s*$/;
const ANSI_CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const BATCH_PROMPT_MS = 5_000;
const PAGERS = ['PAGER', 'GIT_PAGER', 'SYSTEMD_PAGER'] as const;
const WINDOWS_PAGERS = ['GIT_PAGER'] as const;

function signalName(signal: number | undefined): NodeJS.Signals | null {
  if (!signal) return null;
  const found = Object.entries(constants.signals).find(
    ([, value]) => value === signal,
  );
  return found ? (found[0] as NodeJS.Signals) : null;
}

function plainEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env))
    if (value !== undefined) result[key] = value;
  return result;
}

export class PtyChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private readonly rawSubscribers = new Set<(data: string) => void>();

  constructor(
    private readonly pty: PtyProcess,
    private readonly windows = false,
  ) {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer | string, _encoding, done) => {
        if (this.exitCode === null && this.signalCode === null)
          pty.write(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        done();
      },
    });
    pty.onData((data) => {
      for (const listener of this.rawSubscribers) listener(data);
      this.stdout.write(data);
    });
    pty.onExit(({ exitCode, signal }) => {
      const name = signalName(signal);
      this.exitCode = name ? null : exitCode;
      this.signalCode = name;
      this.emit('exit', this.exitCode, this.signalCode);
      this.stdout.end();
      this.stderr.end();
      setImmediate(() => this.emit('close', this.exitCode, this.signalCode));
    });
  }

  get pid(): number {
    return this.pty.pid;
  }

  whenPid(listener: (pid: number) => void): void {
    if (this.pid > 0) return listener(this.pid);
    const stop = this.onRaw(() => {
      if (this.pid <= 0) return;
      stop();
      listener(this.pid);
    });
  }

  onRaw(listener: (data: string) => void): () => void {
    this.rawSubscribers.add(listener);
    return () => this.rawSubscribers.delete(listener);
  }

  write(data: string): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false;
    this.pty.write(data);
    return true;
  }

  interrupt(): void {
    if (!this.write(CTRL_C) || !this.windows) return;
    let tail = '';
    const stop = this.onRaw((data) => {
      tail = (tail + data).replace(ANSI_CSI, '').slice(-200);
      const yes = BATCH_PROMPT.exec(tail)?.[1];
      if (!yes) return;
      stop();
      this.write(`${yes}\r`);
    });
    setTimeout(stop, BATCH_PROMPT_MS).unref();
  }

  resize(cols: number, rows: number): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    try {
      this.pty.resize(Math.max(2, cols), Math.max(1, rows));
    } catch {
      return;
    }
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    try {
      this.pty.kill(this.windows ? undefined : signal);
      return true;
    } catch {
      return false;
    }
  }
}

export function isPtyChild(child: unknown): child is PtyChild {
  return child instanceof PtyChild;
}

export function spawnPty(
  pty: PtyModule,
  spec: { file: string; args: string[] },
  options: { cwd: string; env: NodeJS.ProcessEnv; windows: boolean },
): PtyChild {
  const env = plainEnv(options.env);
  env.TERM = env.TERM && env.TERM !== 'dumb' ? env.TERM : 'xterm-256color';
  env.COLORTERM = env.COLORTERM ?? 'truecolor';
  for (const pager of options.windows ? WINDOWS_PAGERS : PAGERS)
    env[pager] = env[pager] ?? 'cat';
  return new PtyChild(
    pty.spawn(spec.file, options.windows ? spec.args.join(' ') : spec.args, {
      name: 'xterm-256color',
      cols: PTY_COLS,
      rows: PTY_ROWS,
      cwd: options.cwd,
      env,
    }),
    options.windows,
  );
}
