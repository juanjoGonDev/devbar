import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  createTerminalPrompts,
  PROMPT_SILENCE_MS,
  wireTerminalPrompts,
  type TerminalPromptsApp,
} from '../src/main/terminal-prompts.js';
import {
  askContext,
  type AskInput,
  type ConfirmAnswer,
} from '../src/main/prompt-model.js';
import type { ResolvedTarget } from '../src/process/state.js';

interface Asked {
  id: string;
  input: AskInput;
  answer: (answer: ConfirmAnswer) => void;
}

function harness() {
  const asked: Asked[] = [];
  const cancelled: string[] = [];
  const written: [string, string][] = [];
  const opened: string[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const prompts = createTerminalPrompts({
    prompts: {
      ask: (input) => {
        let answer: (value: ConfirmAnswer) => void = () => undefined;
        const outcome = new Promise<ConfirmAnswer>((resolve) => {
          answer = resolve;
        });
        const id = `p${asked.length + 1}`;
        asked.push({ id, input, answer });
        return { id, outcome };
      },
      cancelPrompt: (id) => {
        cancelled.push(id);
        return true;
      },
    },
    write: (id, data) => {
      written.push([id, data]);
      return true;
    },
    describe: (id) =>
      id === 'cmd:g:gone'
        ? null
        : { name: 'web', groupId: 'g', groupName: 'Demo', runOrigin: null },
    openTerminal: (id) => opened.push(id),
    setTimer: (fn, ms) => {
      const timer = { fn, ms, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { live: boolean }).live = false;
    },
  });
  const silence = (): void => {
    for (const timer of timers.splice(0)) if (timer.live) timer.fn();
  };
  return { prompts, asked, cancelled, written, opened, timers, silence };
}

const settle = () => new Promise<void>((done) => setTimeout(done, 0));
const ID = 'cmd:g:web';

describe('src/main/terminal-prompts.ts', () => {
  it('asks once the output falls silent on a yes/no question', async () => {
    const h = harness();
    h.prompts.output(ID, 'Overwrite? [Y/n] ');
    expect(h.asked).toHaveLength(0);
    expect(h.timers[0]?.ms).toBe(PROMPT_SILENCE_MS);
    h.silence();
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.input).toMatchObject({
      kind: 'choice',
      options: ['y', 'n'],
      defaultValue: 'y',
      title: 'web espera una respuesta',
      message: 'Overwrite? [Y/n]',
      groupName: 'Demo',
      cancelLabel: 'Ignorar',
      meta: { source: 'terminal_prompt', groupId: 'g', verified: true },
    });
    h.asked[0]?.answer({ decision: 'confirm', resume: true, value: 'n' });
    await settle();
    expect(h.written).toEqual([[ID, 'n\r']]);
  });

  it('needs a click to answer, so a stray Enter typed in the terminal answers nothing', () => {
    const h = harness();
    h.prompts.output(ID, 'Overwrite? (y/n) ');
    h.silence();
    h.prompts.output('cmd:g:api', 'Password: ');
    h.silence();
    const [choice, secret] = h.asked.map((asked) => asked.input);
    if (!choice || !secret) throw new Error('nothing asked');
    expect(askContext(choice, '').clickToConfirm).toBe(true);
    expect(askContext(secret, '').clickToConfirm).toBeUndefined();
    expect(askContext(secret, '').opensInactive).toBe(true);
    expect(askContext(choice, '').opensInactive).toBe(true);
  });

  it('answers with the word a «yes/no» prompt expects', async () => {
    const h = harness();
    h.prompts.output(ID, 'Continue connecting (yes/no)? ');
    h.silence();
    expect(h.asked[0]?.input.options).toEqual(['yes', 'no']);
    h.asked[0]?.answer({ decision: 'confirm', resume: true, value: 'yes' });
    await settle();
    expect(h.written).toEqual([[ID, 'yes\r']]);
  });

  it('asks for a secret in a hidden field and types it into the terminal', async () => {
    const h = harness();
    h.prompts.output(ID, '[sudo] password for juan: ');
    h.silence();
    expect(h.asked[0]?.input).toMatchObject({
      kind: 'text',
      meta: { secret: true },
    });
    h.asked[0]?.answer({ decision: 'confirm', resume: true, value: 'hunter2' });
    await settle();
    expect(h.written).toEqual([[ID, 'hunter2\r']]);
  });

  it('presses Enter for a «press any key» pause', async () => {
    const h = harness();
    h.prompts.output(ID, 'Press any key to continue');
    h.silence();
    expect(h.asked[0]?.input).toMatchObject({
      kind: 'confirm',
      confirmLabel: 'Continuar',
    });
    h.asked[0]?.answer({ decision: 'confirm', resume: true });
    await settle();
    expect(h.written).toEqual([[ID, '\r']]);
  });

  it('opens the terminal for a menu it cannot answer by itself', async () => {
    const h = harness();
    h.prompts.output(ID, '? Pick a framework › - Use arrow-keys');
    h.silence();
    expect(h.asked[0]?.input.confirmLabel).toBe('Abrir terminal');
    expect(h.asked[0]?.input.meta.needsTerminal).toBe(true);
    h.asked[0]?.answer({ decision: 'confirm', resume: true });
    await settle();
    expect(h.opened).toEqual([ID]);
    expect(h.written).toEqual([]);
  });

  it('writes nothing when the user ignores the notice, and does not ask again', async () => {
    const h = harness();
    h.prompts.output(ID, 'Proceed? (y/n) ');
    h.silence();
    h.asked[0]?.answer({ decision: 'cancel' });
    await settle();
    h.prompts.output(ID, '');
    h.silence();
    expect(h.asked).toHaveLength(1);
    expect(h.written).toEqual([]);
  });

  it('withdraws the notice when the program moves on', async () => {
    const h = harness();
    h.prompts.output(ID, 'Proceed? (y/n) ');
    h.silence();
    h.prompts.output(ID, 'y\r\ncontinuing\r\n');
    expect(h.cancelled).toEqual(['p1']);
    h.asked[0]?.answer({ decision: 'cancel' });
    await settle();
    h.asked[0]?.answer({ decision: 'confirm', resume: true, value: 'y' });
    await settle();
    expect(h.written).toEqual([]);
  });

  it('withdraws the notice when the user types in the terminal, and stays quiet', () => {
    const h = harness();
    h.prompts.output(ID, 'Proceed? (y/n) ');
    h.silence();
    h.prompts.input(ID);
    expect(h.cancelled).toEqual(['p1']);
    h.prompts.output(ID, '');
    h.silence();
    expect(h.asked).toHaveLength(1);
  });

  it('asks again for a new question after the first was answered', async () => {
    const h = harness();
    h.prompts.output(ID, 'First? (y/n) ');
    h.silence();
    h.asked[0]?.answer({ decision: 'confirm', resume: true, value: 'y' });
    await settle();
    h.prompts.output(ID, 'y\r\nSecond? (y/n) ');
    h.silence();
    expect(h.asked.map((entry) => entry.input.message)).toEqual([
      'First? (y/n)',
      'Second? (y/n)',
    ]);
  });

  it('stays quiet for ordinary output, a full-screen program or an unknown run', () => {
    const h = harness();
    h.prompts.output(ID, 'compiled in 120 ms\r\n');
    h.silence();
    h.prompts.output(ID, '\x1b[?1049hProceed? (y/n) ');
    h.silence();
    h.prompts.output('cmd:g:gone', 'Proceed? (y/n) ');
    h.silence();
    expect(h.asked).toEqual([]);
  });

  it('restarts the silence wait on every chunk', () => {
    const h = harness();
    h.prompts.output(ID, 'Proceed? (y/n) ');
    h.prompts.output(ID, '');
    expect(h.timers.filter((timer) => timer.live)).toHaveLength(1);
  });

  it('drops a pending notice and its state when the run ends', () => {
    const h = harness();
    h.prompts.output(ID, 'Proceed? (y/n) ');
    h.silence();
    h.prompts.ended(ID);
    h.prompts.ended(ID);
    h.prompts.input(ID);
    expect(h.cancelled).toEqual(['p1']);
  });

  it('wires itself to the process manager and the logs window', async () => {
    const emitter = new EventEmitter();
    const written: [string, unknown][] = [];
    const opened: string[] = [];
    const asked: AskInput[] = [];
    let status = 'running';
    const app: TerminalPromptsApp = {
      confirms: {
        ask: (input) => {
          asked.push(input);
          return {
            id: 'p1',
            outcome: Promise.resolve({ decision: 'confirm', resume: true }),
          };
        },
        cancelPrompt: () => true,
      },
      processManager: Object.assign(emitter, {
        terminal: {
          write: (id: string, data: unknown) => {
            written.push([id, data]);
            return true;
          },
        },
        getState: () => ({ status }),
        resolveTarget: (id: string) =>
          id === ID
            ? ({
                kind: 'command',
                group: { id: 'g', name: 'Demo' },
                target: { name: 'web' },
              } as unknown as ResolvedTarget)
            : null,
        spawnOrigins: {
          originOf: () => ({ via: 'user' as const }),
        },
      }),
      logWindows: {
        ensureLogsWindow: (id, options) =>
          opened.push(`${id}:${String(options.terminal)}`),
      },
    };
    const prompts = wireTerminalPrompts(app);
    expect(prompts).toBeDefined();
    emitter.emit('terminal', { id: ID, data: '? Pick one ›', end: 12 });
    await new Promise((done) => setTimeout(done, PROMPT_SILENCE_MS + 50));
    await settle();
    expect(asked[0]?.meta).toMatchObject({
      groupId: 'g',
      runOrigin: { via: 'user' },
    });
    expect(opened).toEqual([`${ID}:true`]);
    emitter.emit('terminal:input', ID);
    emitter.emit('terminal:end', ID);
    status = 'stopping';
    emitter.emit('terminal', {
      id: ID,
      data: 'Terminate batch job (Y/N)? ',
      end: 40,
    });
    await new Promise((done) => setTimeout(done, PROMPT_SILENCE_MS + 50));
    expect(asked).toHaveLength(1);
    emitter.emit('terminal', {
      id: 'cmd:x:y',
      data: 'Proceed? (y/n) ',
      end: 1,
    });
    expect(written).toEqual([]);
  });
});
