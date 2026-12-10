import type { PtyChild } from './pty-child.js';
import type { TerminalSnapshot } from '../ipc-contract/terminal-api.js';

interface TerminalRun {
  child: PtyChild;
  buffer: string;
  end: number;
  cols: number;
  rows: number;
  stop: () => void;
}

const DEFAULT_CAP = 256 * 1024;
const MAX_COLS = 1000;
const MAX_ROWS = 500;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;

function trimToCap(buffer: string, cap: number): string {
  if (buffer.length <= cap) return buffer;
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

  constructor(
    private readonly onData: (id: string, data: string, end: number) => void,
    private readonly cap: number = DEFAULT_CAP,
  ) {}

  attach(id: string, child: PtyChild): void {
    this.forget(id);
    const run: TerminalRun = {
      child,
      buffer: '',
      end: 0,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      stop: () => undefined,
    };
    run.stop = child.onRaw((data) => {
      run.buffer = trimToCap(run.buffer + data, this.cap);
      run.end += data.length;
      this.onData(id, data, run.end);
    });
    this.runs.set(id, run);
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
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
      };
    return {
      interactive: true,
      live: isLive(run.child),
      data: run.buffer,
      end: run.end,
      cols: run.cols,
      rows: run.rows,
    };
  }

  write(id: string, data: unknown): boolean {
    const run = this.runs.get(id);
    if (!run || typeof data !== 'string' || data.length === 0) return false;
    return run.child.write(data);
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
