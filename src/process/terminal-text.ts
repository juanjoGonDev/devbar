import { Transform, type Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

export interface TerminalSanitizer {
  write(chunk: string): string;
  end(): string;
}

const MAX_HELD = 4096;
const ESC = '\x1b';

const SEQUENCE =
  /\x1b(?:\[([0-?]*)([ -/]*)([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\|[ -/]*[0-OQ-Z\\^-~])/g;

const LEADING = new RegExp(`^(?:${SEQUENCE.source})`);

const PLAIN_PARAMS = /^[0-9;]*$/;

const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;

function replaceSequence(
  match: string,
  params: string | undefined,
  intermediate: string | undefined,
  final: string | undefined,
): string {
  if (final === undefined) return '';
  if (final === 'm' && !intermediate && PLAIN_PARAMS.test(params ?? ''))
    return match;
  if (final === 'G' && (params === '' || params === '1')) return '\r';
  return '';
}

function clean(text: string): string {
  return text.replace(SEQUENCE, replaceSequence).replace(CONTROL, '');
}

export function createTerminalSanitizer(): TerminalSanitizer {
  let held = '';
  return {
    write(chunk) {
      const text = held + chunk;
      held = '';
      const lastEsc = text.lastIndexOf(ESC);
      if (lastEsc !== -1) {
        const tail = text.slice(lastEsc);
        if (!LEADING.test(tail) && tail.length < MAX_HELD) {
          held = tail;
          return clean(text.slice(0, lastEsc));
        }
      }
      return clean(text);
    },
    end() {
      held = '';
      return '';
    },
  };
}

export function sanitizedStream(input: Readable): Readable {
  const sanitizer = createTerminalSanitizer();
  const decoder = new StringDecoder('utf8');
  return input.pipe(
    new Transform({
      transform(chunk: Buffer | string, _encoding, done) {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        done(null, sanitizer.write(text));
      },
      flush(done) {
        done(null, sanitizer.write(decoder.end()) + sanitizer.end());
      },
    }),
  );
}
