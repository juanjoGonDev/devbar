import { ASK_LIMITS, type AskKind } from './protocol.js';

export interface AskQuestion {
  kind: AskKind;
  title: string;
  message?: string;
  options?: string[];
  default?: string;
  placeholder?: string;
  timeoutSecs?: number;
  from?: string;
  home?: string;
}

export interface AskCommand extends AskQuestion {
  json: boolean;
}

export type ParsedArgs =
  { ok: true; command: AskCommand } | { ok: false; error: string };

const ASK_USAGE = [
  'Uso: devbar ask <confirm|choice|text> "<pregunta>" [opciones]',
  '  --message <texto>      Detalle que se muestra bajo la pregunta',
  '  --option <valor>       Una opción de choice (repítelo, mínimo 2)',
  '  --default <valor>      Respuesta al caducar (confirm: confirm|cancel)',
  '  --timeout <segundos>   Entre 1 y 600',
  '  --placeholder <texto>  Texto de ayuda del campo en text',
  '  --from <nombre>        Quién pregunta, si no lo lanzó DevBar',
  '  --json                 Imprime {answer, outcome, answeredBy}',
].join('\n');

const KINDS: readonly AskKind[] = ['confirm', 'choice', 'text'];
const VALUE_FLAGS = new Set([
  '--message',
  '--option',
  '--default',
  '--timeout',
  '--placeholder',
  '--from',
  '--home',
]);

const fail = (error: string): ParsedArgs => ({ ok: false, error });

function checkLimits(command: AskQuestion): string | null {
  if (command.title.trim() === '') return 'La pregunta no puede estar vacía.';
  if (command.title.length > ASK_LIMITS.title)
    return `La pregunta admite como mucho ${String(ASK_LIMITS.title)} caracteres.`;
  if ((command.message?.length ?? 0) > ASK_LIMITS.message)
    return `--message admite como mucho ${String(ASK_LIMITS.message)} caracteres.`;
  if ((command.from?.length ?? 0) > ASK_LIMITS.from)
    return `--from admite como mucho ${String(ASK_LIMITS.from)} caracteres.`;
  if ((command.placeholder?.length ?? 0) > ASK_LIMITS.option)
    return `--placeholder admite como mucho ${String(ASK_LIMITS.option)} caracteres.`;
  if ((command.default?.length ?? 0) > ASK_LIMITS.value)
    return `--default admite como mucho ${String(ASK_LIMITS.value)} caracteres.`;
  return null;
}

function checkKind(command: AskQuestion): string | null {
  const options = command.options ?? [];
  if (command.kind !== 'choice' && options.length > 0)
    return '--option solo vale para choice.';
  if (command.kind === 'choice') {
    if (options.length < 2) return 'choice necesita al menos dos --option.';
    if (options.length > ASK_LIMITS.options)
      return `choice admite como mucho ${String(ASK_LIMITS.options)} opciones.`;
    if (options.some((o) => o === '' || o.length > ASK_LIMITS.option))
      return 'Cada --option debe tener entre 1 y 200 caracteres.';
    if (command.default !== undefined && !options.includes(command.default))
      return '--default debe ser una de las opciones.';
  }
  if (
    command.kind === 'confirm' &&
    command.default !== undefined &&
    command.default !== 'confirm' &&
    command.default !== 'cancel'
  )
    return '--default de confirm debe ser confirm o cancel.';
  return null;
}

export function validateQuestion(question: AskQuestion): string | null {
  const secs = question.timeoutSecs;
  if (
    secs !== undefined &&
    (!Number.isInteger(secs) ||
      secs < ASK_LIMITS.minSecs ||
      secs > ASK_LIMITS.maxSecs)
  )
    return 'timeoutSecs debe ser un entero entre 1 y 600.';
  return checkLimits(question) ?? checkKind(question);
}

function parseTimeout(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const secs = Number(value);
  return secs >= ASK_LIMITS.minSecs && secs <= ASK_LIMITS.maxSecs ? secs : null;
}

export function parseAskArgs(argv: readonly string[]): ParsedArgs {
  const [verb, kindArg, ...rest] = argv;
  if (verb !== 'ask') return fail(ASK_USAGE);
  const kind = KINDS.find((each) => each === kindArg);
  if (!kind) return fail(ASK_USAGE);
  const positional: string[] = [];
  const options: string[] = [];
  const values = new Map<string, string>();
  let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? '';
    if (arg === '--json') json = true;
    else if (VALUE_FLAGS.has(arg)) {
      const value = rest[index + 1];
      if (value === undefined) return fail(`Falta el valor de ${arg}.`);
      index += 1;
      if (arg === '--option') options.push(value);
      else values.set(arg, value);
    } else if (arg.startsWith('--')) return fail(`Opción desconocida: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length !== 1) return fail(ASK_USAGE);
  const timeout = values.get('--timeout');
  const timeoutSecs = timeout === undefined ? undefined : parseTimeout(timeout);
  if (timeoutSecs === null)
    return fail('--timeout debe ser un entero entre 1 y 600.');
  const pick = (flag: string): Record<string, string> => {
    const value = values.get(flag);
    return value === undefined ? {} : { [flag.slice(2)]: value };
  };
  const command: AskCommand = {
    kind,
    title: positional[0] ?? '',
    json,
    ...pick('--message'),
    ...pick('--default'),
    ...pick('--placeholder'),
    ...pick('--from'),
    ...pick('--home'),
    ...(options.length > 0 ? { options } : {}),
    ...(timeoutSecs === undefined ? {} : { timeoutSecs }),
  };
  const error = validateQuestion(command);
  return error ? fail(error) : { ok: true, command };
}
