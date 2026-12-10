import { describe, expect, it } from 'vitest';
import {
  classifyPromptLine,
  PromptLineTracker,
} from '../src/process/prompt-line.js';

describe('src/process/prompt-line.ts', () => {
  describe('classifyPromptLine', () => {
    it.each([
      ['Proceed? (y/n) ', 'yesno', undefined],
      ['Overwrite file? [Y/n]', 'yesno', 'y'],
      ['Delete everything? [y/N]: ', 'yesno', 'n'],
      ['Continue (yes/no)?', 'yesno', undefined],
      ['Sure? (N/y)', 'yesno', 'n'],
      ['[sudo] password for juan: ', 'secret', undefined],
      ['Enter passphrase for key: ', 'secret', undefined],
      ['Contraseña: ', 'secret', undefined],
      ['API key:', 'secret', undefined],
      ['Press any key to continue...', 'key', undefined],
      ['Press ENTER to open the browser', 'key', undefined],
      [
        '? Pick a framework › - Use arrow-keys. Return to submit.',
        'menu',
        undefined,
      ],
      ['? Project name › my-app', 'menu', undefined],
      ['(Use arrow keys)', 'menu', undefined],
    ])('reads %j as a %s prompt', (line, kind, fallback) => {
      const match = classifyPromptLine(line);
      expect(match?.kind).toBe(kind);
      expect(match?.defaultValue).toBe(fallback);
      expect(match?.line).toBe(line.trimEnd());
    });

    it.each([
      '',
      '   ',
      'VITE v7 ready in 312 ms',
      'Errors:',
      'Compiling...',
      'token refreshed: ok',
      'y/n are both fine answers here',
    ])('does not mistake %j for a prompt', (line) => {
      expect(classifyPromptLine(line)).toBeNull();
    });
  });

  it('offers the words the prompt asked for, with its default', () => {
    expect(classifyPromptLine('Continue connecting (yes/no)?')).toMatchObject({
      answers: ['yes', 'no'],
    });
    expect(classifyPromptLine('Really? [YES/no]')).toMatchObject({
      answers: ['yes', 'no'],
      defaultValue: 'yes',
    });
    expect(classifyPromptLine('Keep it? (N/y)')).toMatchObject({
      answers: ['y', 'n'],
      defaultValue: 'n',
    });
  });

  describe('PromptLineTracker', () => {
    it('follows the last line across chunks, without colours or cursor codes', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('starting\r\n\x1b[32m?\x1b[39m Continue ');
      tracker.feed('\x1b[2m(y/n)\x1b[22m ');
      expect(tracker.lastLine()).toBe('? Continue (y/n) ');
      tracker.feed('y\r\ndone\r\n');
      expect(tracker.lastLine()).toBe('');
    });

    it('overwrites the line the way a carriage return does', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('progress 10%\rprogress 100%');
      expect(tracker.lastLine()).toBe('progress 100%');
      tracker.feed('\rok');
      expect(tracker.lastLine()).toBe('okogress 100%');
    });

    it('overwrites from a carriage return that ended the previous chunk', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('Progress 50%\r');
      tracker.feed('? Pick one › ');
      expect(tracker.lastLine()).toBe('? Pick one › ');
      tracker.feed('abc\r');
      tracker.feed('\x1b[0m');
      tracker.feed('\n');
      expect(tracker.lastLine()).toBe('');
    });

    it('knows when a full-screen program takes over', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('\x1b[?1049h');
      expect(tracker.inAlternateScreen()).toBe(true);
      tracker.feed('\x1b[?1049l');
      expect(tracker.inAlternateScreen()).toBe(false);
    });

    it('waits for the rest of an escape code split across chunks', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('Continue? \x1b[');
      tracker.feed('2m(y/n)\x1b[22m ');
      expect(tracker.lastLine()).toBe('Continue? (y/n) ');
      tracker.feed('\x1b]0;tit');
      tracker.feed('le\x07');
      expect(tracker.lastLine()).toBe('Continue? (y/n) ');
      tracker.feed('\x1b[?10');
      tracker.feed('49h');
      expect(tracker.inAlternateScreen()).toBe(true);
    });

    it('holds a title whose terminator is cut right after its escape', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('\x1b]0;my title\x1b');
      tracker.feed('\\? Pick one › ');
      expect(tracker.lastLine()).toBe('? Pick one › ');
    });

    it('drops a broken escape code instead of holding the line back', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('a\x1b[\nOverwrite? (y/n) ');
      expect(tracker.lastLine()).toBe('Overwrite? (y/n) ');
    });

    it('keeps only the end of a runaway line', () => {
      const tracker = new PromptLineTracker();
      tracker.feed('x'.repeat(1000));
      expect(tracker.lastLine()).toHaveLength(400);
    });
  });
});
