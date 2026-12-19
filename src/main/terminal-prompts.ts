import {
  classifyPromptLine,
  PromptLineTracker,
  type TerminalPromptMatch,
} from '../process/prompt-line.js';
import type { ResolvedTarget } from '../process/state.js';
import type { RunOrigin } from '../run-origin.js';
import type { ConfirmQueue } from './confirm-queue-types.js';
import type { AskInput, ConfirmAnswer } from './prompt-model.js';

interface TerminalPromptTarget {
  name: string;
  groupId: string | null;
  groupName: string | null;
  runOrigin: RunOrigin | null;
}

export interface TerminalPromptsDeps {
  prompts: Pick<ConfirmQueue, 'ask' | 'cancelPrompt'>;
  write: (id: string, data: string) => boolean;
  describe: (id: string) => TerminalPromptTarget | null;
  openTerminal: (id: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface TerminalPrompts {
  output(id: string, data: string): void;
  input(id: string): void;
  ended(id: string): void;
}

interface RunWatch {
  tracker: PromptLineTracker;
  timer: unknown;
  promptId: string | null;
  settledLine: string | null;
}

export const PROMPT_SILENCE_MS = 1200;
const PROMPT_SECS = 300;

function askInput(
  match: TerminalPromptMatch,
  target: TerminalPromptTarget,
): AskInput {
  const base = {
    name: target.name,
    title: `${target.name} espera una respuesta`,
    message: match.line.trim(),
    secs: PROMPT_SECS,
    onTimeout: 'cancel' as const,
    groupName: target.groupName,
    cancelLabel: 'Ignorar',
    requestedBy: {
      label: target.name,
      verified: true,
      detail: 'Detectado en su terminal',
    },
    meta: {
      source: 'terminal_prompt' as const,
      runOrigin: target.runOrigin,
      groupId: target.groupId,
      verified: true,
      ...(match.kind === 'secret' ? { secret: true } : {}),
      ...(match.kind === 'menu' ? { needsTerminal: true } : {}),
    },
  };
  if (match.kind === 'yesno')
    return {
      ...base,
      kind: 'choice',
      options: match.answers ?? ['y', 'n'],
      ...(match.defaultValue ? { defaultValue: match.defaultValue } : {}),
    };
  if (match.kind === 'secret')
    return {
      ...base,
      kind: 'text',
      placeholder: 'Se escribe en la terminal y no se guarda',
    };
  if (match.kind === 'key')
    return { ...base, kind: 'confirm', confirmLabel: 'Continuar' };
  return { ...base, kind: 'confirm', confirmLabel: 'Abrir terminal' };
}

export function createTerminalPrompts(
  deps: TerminalPromptsDeps,
): TerminalPrompts {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const runs = new Map<string, RunWatch>();

  function watch(id: string): RunWatch {
    let run = runs.get(id);
    if (!run) {
      run = {
        tracker: new PromptLineTracker(),
        timer: null,
        promptId: null,
        settledLine: null,
      };
      runs.set(id, run);
    }
    return run;
  }

  function withdraw(run: RunWatch): void {
    if (run.timer !== null) clearTimer(run.timer);
    run.timer = null;
    const pending = run.promptId;
    run.promptId = null;
    if (pending) deps.prompts.cancelPrompt(pending);
  }

  function respond(
    id: string,
    match: TerminalPromptMatch,
    answer: ConfirmAnswer,
  ): void {
    if (answer.decision !== 'confirm') return;
    if (match.kind === 'menu') return void deps.openTerminal(id);
    if (match.kind === 'key') return void deps.write(id, '\r');
    if (answer.value !== undefined) deps.write(id, `${answer.value}\r`);
  }

  function check(id: string, run: RunWatch): void {
    run.timer = null;
    if (run.promptId || run.tracker.inAlternateScreen()) return;
    const line = run.tracker.lastLine();
    if (line === run.settledLine) return;
    const match = classifyPromptLine(line);
    if (!match) return;
    const target = deps.describe(id);
    if (!target) return;
    const { id: promptId, outcome } = deps.prompts.ask(askInput(match, target));
    run.promptId = promptId;
    void outcome.then((answer) => {
      if (run.promptId !== promptId) return;
      run.promptId = null;
      run.settledLine = line;
      respond(id, match, answer);
    });
  }

  return {
    output(id, data) {
      const run = watch(id);
      const before = run.tracker.lastLine();
      run.tracker.feed(data);
      if (run.tracker.lastLine() !== before) {
        withdraw(run);
        run.settledLine = null;
      } else if (run.timer !== null) clearTimer(run.timer);
      run.timer = setTimer(() => check(id, run), PROMPT_SILENCE_MS);
    },
    input(id) {
      const run = runs.get(id);
      if (!run) return;
      withdraw(run);
      run.settledLine = run.tracker.lastLine();
    },
    ended(id) {
      const run = runs.get(id);
      if (!run) return;
      withdraw(run);
      runs.delete(id);
    },
  };
}

export interface TerminalPromptsApp {
  confirms: Pick<ConfirmQueue, 'ask' | 'cancelPrompt'>;
  processManager: {
    on(
      event: 'terminal',
      listener: (chunk: { id: string; data: string }) => void,
    ): unknown;
    on(
      event: 'terminal:input' | 'terminal:end',
      listener: (id: string) => void,
    ): unknown;
    terminal: { write(id: string, data: unknown): boolean };
    getState(id: string): { status: string };
    resolveTarget(processId: string): ResolvedTarget | null;
    spawnOrigins: { originOf(processId: string): RunOrigin | null };
  };
  logWindows: {
    ensureLogsWindow(processId: string, options: { terminal: true }): unknown;
  };
}

export function wireTerminalPrompts(app: TerminalPromptsApp): TerminalPrompts {
  const { processManager } = app;
  const prompts = createTerminalPrompts({
    prompts: app.confirms,
    write: (id, data) => processManager.terminal.write(id, data),
    describe: (id) => {
      if (processManager.getState(id).status === 'stopping') return null;
      const resolved = processManager.resolveTarget(id);
      if (!resolved) return null;
      return {
        name: resolved.target.name,
        groupId: resolved.group.id,
        groupName: resolved.group.name,
        runOrigin: processManager.spawnOrigins.originOf(id),
      };
    },
    openTerminal: (id) =>
      void app.logWindows.ensureLogsWindow(id, { terminal: true }),
  });
  processManager.on('terminal', ({ id, data }) => prompts.output(id, data));
  processManager.on('terminal:input', (id) => prompts.input(id));
  processManager.on('terminal:end', (id) => prompts.ended(id));
  return prompts;
}
