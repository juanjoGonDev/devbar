import { isPtyChild, type PtyChild } from './pty-child.js';
import type {
  TerminalChunk,
  TerminalSnapshot,
} from '../ipc-contract/terminal-api.js';

export interface TerminalFeedHooks {
  data: (chunk: TerminalChunk) => void;
  input?: (id: string) => void;
  ended?: (id: string) => void;
}

interface TerminalRun {
  child: PtyChild;
  buffer: string;
  end: number;
  run: number;
  cols: number;
  rows: number;
  stop: () => void;
}

const DEFAULT_CAP = 256 * 1024;
const MAX_COLS = 1000;
const MAX_ROWS = 500;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;

const TRIM_SLACK = 1.25;

function trimToCap(buffer: string, cap: number): string {
  if (buffer.length <= cap * TRIM_SLACK) return buffer;
  const tail = buffer.slice(-cap);
  const lineStart = tail.indexOf('\n');
  return lineStart === -1 ? tail : tail.slice(lineStart + 1);
}

function isLive(child: PtyChild): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function dimension(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 1 || value > max) return null;
  return value;
}

export class TerminalFeed {
  private readonly runs = new Map<string, TerminalRun>();
  private lastRun = 0;

  constructor(
    private readonly hooks: TerminalFeedHooks,
    private readonly cap: number = DEFAULT_CAP,
  ) {}

  attach(id: string, child: PtyChild): void {
    this.forget(id);
    const run: TerminalRun = {
      child,
      buffer: '',
      end: 0,
      run: ++this.lastRun,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      stop: () => undefined,
    };
    const stopRaw = child.onRaw((data) => {
      run.buffer = trimToCap(run.buffer + data, this.cap);
      run.end += data.length;
      this.hooks.data({ id, data, end: run.end, run: run.run });
    });
    const exited = (): void => {
      if (this.runs.get(id) === run) this.hooks.ended?.(id);
    };
    child.once('exit', exited);
    run.stop = () => {
      stopRaw();
      child.off('exit', exited);
    };
    this.runs.set(id, run);
  }

  follow(id: string, child: unknown): void {
    if (isPtyChild(child)) this.attach(id, child);
    else this.forget(id);
  }

  forget(id: string): void {
    this.runs.get(id)?.stop();
    this.runs.delete(id);
  }

  snapshot(id: string): TerminalSnapshot {
    const run = this.runs.get(id);
    if (!run)
      return {
        interactive: false,
        live: false,
        data: '',
        end: 0,
        run: 0,
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
      };
    return {
      interactive: true,
      live: isLive(run.child),
      data: run.buffer,
      end: run.end,
      run: run.run,
      cols: run.cols,
      rows: run.rows,
    };
  }

  write(id: string, data: unknown): boolean {
    const run = this.runs.get(id);
    if (!run || typeof data !== 'string' || data.length === 0) return false;
    if (!run.child.write(data)) return false;
    this.hooks.input?.(id);
    return true;
  }

  resize(id: string, cols: unknown, rows: unknown): boolean {
    const run = this.runs.get(id);
    const width = dimension(cols, MAX_COLS);
    const height = dimension(rows, MAX_ROWS);
    if (!run || width === null || height === null || !isLive(run.child))
      return false;
    run.cols = width;
    run.rows = height;
    run.child.resize(width, height);
    return true;
  }
}
