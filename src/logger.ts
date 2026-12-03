import fs, { type WriteStream } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import {
  createErrorJournal,
  type ErrorJournal,
  type ProblemEntry,
} from './error-journal.js';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
let stream: WriteStream | null = null,
  bytesWritten = 0,
  maxBytes = DEFAULT_MAX_BYTES,
  capWarned = false,
  journal: ErrorJournal | null = null,
  session = '',
  versionTag = '',
  errorListener: ((entry: ProblemEntry) => void) | null = null,
  /** The listener is running: an error it causes is recorded, not handed
   *  back to it (that would loop). */
  inErrorListener = false;

/** Where the run before this one left its log: `app.log` → `app.previous.log`. */
export function previousLogPath(filePath: string): string {
  const ext = path.extname(filePath);
  return `${filePath.slice(0, filePath.length - ext.length)}.previous${ext}`;
}

/**
 * The previous session's log is exactly what a crash or an update relaunch
 * needs, so it is rotated aside (overwriting the older one) instead of
 * truncated. Only when the rename fails does the old truncation apply.
 */
function rotate(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  try {
    fs.renameSync(filePath, previousLogPath(filePath));
  } catch {
    fs.writeFileSync(filePath, '');
  }
}

function openJournal(filePath: string, appVersion: string): void {
  session = new Date().toISOString();
  journal = createErrorJournal({
    filePath: path.join(path.dirname(filePath), 'errors.json'),
    fs,
    now: () => new Date(),
    session,
    appVersion,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  });
}

/** Recent warn/error entries, this session and persisted ones, oldest first. */
export function recentProblems(): ProblemEntry[] {
  return journal ? journal.entries() : [];
}

/** The id this session stamps on its problems (its start time). */
export function currentSession(): string {
  return session;
}

/**
 * Who hears about each error as it is recorded (one listener; null stops).
 * It never breaks logging: what it throws is swallowed, and errors it
 * causes itself are recorded without reaching it again.
 */
export function onErrorRecorded(
  listener: ((entry: ProblemEntry) => void) | null,
): void {
  errorListener = listener;
}

/** Persist pending problems now: crash and exit paths cannot wait. */
export function flushProblems(): void {
  journal?.flush();
}
function safeFormat(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  )
    return String(value);
  if (value instanceof Error)
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return '[unserializable]';
  }
}
/**
 * `version` is the running app's: every line carries it, so a log that spans
 * an update (or one pasted into a report) says which build wrote each line.
 */
export function init(options: {
  filePath: string;
  version: string;
  maxBytes?: number;
}): void {
  const { filePath, version, maxBytes: cap } = options;
  if (!filePath) throw new Error('logger.init requires { filePath }');
  versionTag = `[v${version}]`;
  maxBytes =
    typeof cap === 'number' && Number.isFinite(cap) && cap > 0
      ? cap
      : DEFAULT_MAX_BYTES;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    rotate(filePath);
    openJournal(filePath, version);
    const opened = fs.createWriteStream(filePath, { flags: 'a' });
    // An unlistened stream error is an uncaught exception in the main
    // process: a log that cannot be written stops logging, nothing more.
    opened.on('error', () => {
      if (stream === opened) stream = null;
    });
    stream = opened;
    bytesWritten = 0;
    capWarned = false;
    write('info', 'logger', [
      `Log session started → ${filePath} (cap ${maxBytes} bytes)`,
    ]);
  } catch (error: unknown) {
    stream = null;
    try {
      process.stderr.write(
        `[logger] init failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    } catch {}
  }
}
function recordProblem(level: string, origin: string, values: unknown[]): void {
  const lvl = level.trim();
  if (!journal || (lvl !== 'warn' && lvl !== 'error')) return;
  const entry = journal.record(
    lvl,
    origin === 'main' ? 'main' : `renderer:${origin}`,
    values.map(safeFormat).join(' '),
  );
  if (lvl !== 'error' || !errorListener || inErrorListener) return;
  inErrorListener = true;
  try {
    errorListener(entry);
  } catch (error: unknown) {
    // Traced, never rethrown: a warning, which the listener never hears.
    // Guarded too: what it threw may have no string form, or a `message`
    // that throws, and neither may stop the entry reaching the log.
    try {
      write('warn', 'main', [
        `[logger] error listener failed: ${error instanceof Error ? error.message : safeFormat(error)}`,
      ]);
    } catch {
      write('warn', 'main', ['[logger] error listener failed']);
    }
  } finally {
    inErrorListener = false;
  }
}
function write(level: string, origin: string, args: unknown): void {
  // Before the stream and cap checks: a session whose app.log filled up or
  // broke must still keep its failures for the report.
  recordProblem(
    level,
    origin || 'renderer',
    Array.isArray(args) ? args : [args],
  );
  if (!stream) return;
  if (bytesWritten >= maxBytes) {
    if (!capWarned) {
      capWarned = true;
      try {
        stream.write(
          `[${new Date().toISOString()}] ${versionTag} [warn ] [logger] Cap reached (${maxBytes} bytes). Further entries dropped this session.\n`,
        );
      } catch {}
    }
    return;
  }
  try {
    const ts = new Date().toISOString(),
      lvl = (level || 'log').padEnd(5),
      values = Array.isArray(args) ? args : [args],
      line = `[${ts}] ${versionTag} [${lvl}] [${origin || '?'}] ${values.map(safeFormat).join(' ')}\n`;
    stream.write(line);
    bytesWritten += Buffer.byteLength(line);
  } catch {}
}
/**
 * Reading the log back for the bug report: ONE bounded read from the end,
 * so a click on «Reportar fallo» can never pull an oversized file into
 * memory (the write-side cap lets one huge entry overshoot it). The window
 * is sized to cover everything the report extracts — the clipboard tail is
 * at most 12k chars, ≤48k bytes even in the worst all-4-byte-UTF-8 case.
 * Any read failure simply reports without a log.
 */
export const REPORT_TAIL_BYTES = 64 * 1024;

export function readTail(filePath: string, maxBytes: number): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - maxBytes);
    // Peek the byte BEFORE the window: if it is a newline the window opens
    // on a complete line and must be kept — the blind drop-to-first-newline
    // below would discard it, and an exact-fit window would read as empty.
    const readStart = start > 0 ? start - 1 : start;
    const length = size - readStart;
    if (length === 0) return '';
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, readStart);
    const text = buffer.subarray(0, read).toString('utf8');
    if (start === 0) return text;
    if (buffer[0] === 0x0a) return text.slice(1);
    // The window begins mid-file, mid-line: drop the torn first entry
    // rather than show half a line in the report.
    const nl = text.indexOf('\n');
    return nl === -1 ? '' : text.slice(nl + 1);
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

export function attachMainConsole(): void {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try {
        original(...args);
      } catch {}
      write(level, 'main', args);
    };
  }
}
/**
 * Electron's own level names, mapped to the ones this log writes. The event
 * carries them as strings; the positional `(event, level, message)` form this
 * used to read is deprecated and Electron warns about it on every message —
 * into this very log — so it reads the event object instead.
 */
const CONSOLE_LEVELS: Record<string, string> = {
  debug: 'verbose',
  info: 'info',
  warning: 'warn ',
  error: 'error',
};

export function attachWindowConsole(win: BrowserWindow, origin: string): void {
  if (!win.webContents) return;
  win.webContents.on('console-message', (details) => {
    const { level, message, lineNumber, sourceId } = details;
    // A renderer error is worth locating: the line and source are the only
    // way back to it from a packaged build, where there are no devtools.
    const where =
      level === 'error' && sourceId
        ? ` (${sourceId}:${String(lineNumber)})`
        : '';
    write(CONSOLE_LEVELS[level] ?? 'log', origin || 'renderer', [
      `${message}${where}`,
    ]);
  });
}
