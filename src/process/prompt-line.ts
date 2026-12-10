import { splitEscapes } from './terminal-text.js';

type TerminalPromptKind = 'yesno' | 'secret' | 'key' | 'menu';

export interface TerminalPromptMatch {
  kind: TerminalPromptKind;
  line: string;
  answers?: [yes: string, no: string];
  defaultValue?: string;
}

const YES_NO = /[([]\s*(y(?:es)?)\s*\/\s*(n(?:o)?)\s*[)\]]\s*[:?]?\s*$/i;
const NO_YES = /[([]\s*(n(?:o)?)\s*\/\s*(y(?:es)?)\s*[)\]]\s*[:?]?\s*$/i;
const SECRET =
  /(?:password|passphrase|contraseña|token|api[ _-]?key|secret|one[- ]time code|otp|verification code)(?:\s+for\s+[^:]+)?\s*:\s*$/i;
const PRESS_KEY =
  /\bpress (?:any key|enter|return)\b.*$|\bpulsa (?:cualquier tecla|intro|enter)\b.*$/i;
const MENU = /^\s*[?✔✖]\s.+[›❯▸▶»]\s*\S*\s*$/u;
const ARROWS = /\buse arrow[- ]keys\b|\(use arrows?\b|↑↓/i;

const SEQUENCE_BODY =
  '\\x1b(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)|P[^\\x1b]*\\x1b\\\\|[ -/]*[0-OQ-Z\\\\^-~])';
const SEQUENCE = new RegExp(SEQUENCE_BODY, 'g');
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const ALT_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g;
const MAX_LINE = 400;

function defaultOf(yes: string, no: string): 'y' | 'n' | undefined {
  const yesUpper = yes[0] === 'Y';
  const noUpper = no[0] === 'N';
  if (yesUpper === noUpper) return undefined;
  return yesUpper ? 'y' : 'n';
}

function yesNoMatch(
  line: string,
  yes: string,
  no: string,
): TerminalPromptMatch {
  const answers: [string, string] = [yes.toLowerCase(), no.toLowerCase()];
  const fallback = defaultOf(yes, no);
  if (!fallback) return { kind: 'yesno', line, answers };
  const defaultValue = fallback === 'y' ? answers[0] : answers[1];
  return { kind: 'yesno', line, answers, defaultValue };
}

export function classifyPromptLine(raw: string): TerminalPromptMatch | null {
  const line = raw.trimEnd();
  if (line.trim() === '') return null;
  if (SECRET.test(line)) return { kind: 'secret', line };
  const yesNo = YES_NO.exec(line);
  if (yesNo?.[1] && yesNo[2]) return yesNoMatch(line, yesNo[1], yesNo[2]);
  const noYes = NO_YES.exec(line);
  if (noYes?.[1] && noYes[2]) return yesNoMatch(line, noYes[2], noYes[1]);
  if (PRESS_KEY.test(line)) return { kind: 'key', line };
  if (MENU.test(line) || ARROWS.test(line)) return { kind: 'menu', line };
  return null;
}

export class PromptLineTracker {
  private line = '';
  private alternate = false;
  private held = '';
  private carriage = false;

  private complete(chunk: string): string {
    const parts = splitEscapes(this.held + chunk);
    this.held = parts.held;
    return parts.ready;
  }

  feed(chunk: string): void {
    const data = this.complete(chunk);
    for (const match of data.matchAll(ALT_SCREEN))
      this.alternate = match[1] === 'h';
    const stripped = data.replace(SEQUENCE, '').replace(CONTROL, '');
    const text = (this.carriage ? '\r' : '') + stripped;
    if (stripped) this.carriage = stripped.endsWith('\r');
    const lastBreak = text.lastIndexOf('\n');
    const tail =
      lastBreak === -1 ? this.line + text : text.slice(lastBreak + 1);
    let shown = '';
    for (const part of tail.split('\r'))
      shown = part + shown.slice(part.length);
    this.line = shown.slice(-MAX_LINE);
  }

  lastLine(): string {
    return this.line;
  }

  inAlternateScreen(): boolean {
    return this.alternate;
  }
}
