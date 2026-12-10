import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  createTerminalSanitizer,
  sanitizedStream,
} from '../src/process/terminal-text.js';
import { wantedMode } from '../src/process/spawn-child.js';

const clean = (...chunks: string[]): string => {
  const sanitizer = createTerminalSanitizer();
  return (
    chunks.map((chunk) => sanitizer.write(chunk)).join('') + sanitizer.end()
  );
};

describe('src/process/terminal-text.ts', () => {
  it('keeps colours and drops what moves the cursor or sets the title', () => {
    expect(
      clean('\x1b[?25l\x1b]0;vite\x07\x1b[32mready\x1b[39m\x1b[K\r\n'),
    ).toBe('\x1b[32mready\x1b[39m\r\n');
  });

  it('turns «back to column one» into a carriage return, for progress bars', () => {
    expect(clean('10%\x1b[1G20%\x1b[G30%\n')).toBe('10%\r20%\r30%\n');
  });

  it('waits for a sequence cut between two chunks', () => {
    expect(clean('a\x1b[3', '1mred\x1b[0m\n')).toBe('a\x1b[31mred\x1b[0m\n');
    expect(clean('b\x1b]0;tit', 'le\x1b\\c\n')).toBe('bc\n');
  });

  it('drops stray control characters but keeps tabs and line ends', () => {
    expect(clean('a\x07b\x08\tc\r\n')).toBe('ab\tc\r\n');
  });

  it('drops private-mode switches and keypad modes', () => {
    expect(clean('\x1b[?1049h\x1b=\x1b>x\x1b[?2004l\n')).toBe('x\n');
  });

  it('drops colour forms the log view cannot strip, keeping plain ones', () => {
    expect(clean('\x1b[38:2::255:0:0mred\x1b[0m \x1b[38;5;208mo\x1b[m\n')).toBe(
      'red\x1b[0m \x1b[38;5;208mo\x1b[m\n',
    );
  });

  it('drops an unfinished sequence at the end but keeps the text after it', () => {
    expect(clean('tail\x1b[')).toBe('tail');
    expect(clean('tail\x1b[ été')).toBe('tailété');
  });

  it('never leaks a title whose terminator is cut between chunks', () => {
    expect(clean('a\x1b]0;title\x1b', '\\b\n')).toBe('ab\n');
  });

  it('lets text through at once when a broken code is followed by a line end', () => {
    const sanitizer = createTerminalSanitizer();
    expect(sanitizer.write('x\x1b[\nready\n')).toBe('x[\nready\n');
  });

  it('cleans a whole stream, UTF-8 split across chunks included', async () => {
    const input = new PassThrough();
    const out = sanitizedStream(input);
    let text = '';
    out.on('data', (d: Buffer | string) => (text += d.toString()));
    const done = new Promise((r) => out.on('end', r));
    const bytes = Buffer.from('ñ\x1b[2Kok\n');
    input.write(bytes.subarray(0, 1));
    input.end(bytes.subarray(1));
    await done;
    expect(text).toBe('ñok\n');
  });
});

describe('wantedMode in src/process/spawn-child.ts', () => {
  it('follows the item, else the global setting', () => {
    expect(wantedMode(undefined, true)).toBe('pty');
    expect(wantedMode(undefined, false)).toBe('pipe');
    expect(wantedMode('pipe', true)).toBe('pipe');
    expect(wantedMode('pty', false)).toBe('pty');
  });
});
