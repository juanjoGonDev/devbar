import { describe, expect, it } from 'vitest';
import {
  createConfirmQueue,
  type AskInput,
  type ConfirmWindowLike,
} from '../src/main/confirm-queue.js';
import { makeCommand, makeGroup } from './helpers/main-fakes.js';

interface Timer {
  fire: () => void;
  cleared: boolean;
  ms: number;
}

function harness() {
  const windows: {
    token: string;
    win: ConfirmWindowLike & { closed: boolean };
  }[] = [];
  const timers: Timer[] = [];
  const pushed: { token: string; secs: number | null; note?: string }[] = [];
  const answered: string[] = [];
  let seq = 0;
  let ids = 0;
  const clock = { now: 1_000_000 };
  const queue = createConfirmQueue({
    openWindow: (token) => {
      const win = {
        closed: false,
        isDestroyed: () => win.closed,
        close: () => {
          win.closed = true;
        },
      };
      windows.push({ token, win });
      return win;
    },
    logo: () => '',
    newToken: () => `t${++seq}`,
    newPromptId: () => `p${++ids}`,
    setTimer: (fn, ms) => {
      const timer: Timer = { fire: fn, cleared: false, ms };
      timers.push(timer);
      return timer as unknown as NodeJS.Timeout;
    },
    clearTimer: (timer) => {
      (timer as unknown as Timer).cleared = true;
    },
    now: () => clock.now,
    contextChanged: (token, context) =>
      pushed.push({
        token,
        secs: context.secs,
        ...(context.escalation ? { note: context.escalation.note } : {}),
      }),
  });
  queue.onAnswered((prompt) => answered.push(prompt.id));
  return { queue, windows, timers, clock, pushed, answered };
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function askInput(overrides: Partial<AskInput> = {}): AskInput {
  return {
    kind: 'choice',
    name: 'browser-recoder',
    message: 'Entorno',
    options: ['dev', 'prod'],
    defaultValue: 'dev',
    secs: 30,
    onTimeout: 'confirm',
    groupName: null,
    requestedBy: { label: 'browser-recoder', verified: false },
    meta: {
      source: 'process_ask',
      runOrigin: null,
      groupId: null,
      verified: false,
    },
    ...overrides,
  };
}

const mcpOrigin = {
  via: 'mcp' as const,
  clientId: 'c1',
  clientName: 'Claude Code',
  callId: 'call1',
};

describe('src/main/confirm-queue.ts prompts', () => {
  it('keeps asked confirmations off the phone, which can only start things', async () => {
    for (const source of [
      'process_ask',
      'terminal_prompt',
      'mcp_ask',
    ] as const) {
      const { queue, windows } = harness();
      queue.ask(
        askInput({
          kind: 'confirm',
          options: [],
          meta: { source, runOrigin: null, groupId: null, verified: false },
        }),
      );
      await tick();
      expect(windows).toHaveLength(1);
      expect(queue.pending()).toEqual([]);
    }
  });

  it('lists an element confirmation with the run origin that asked', async () => {
    const { queue } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: 10, name: 'Web' }),
      makeGroup({ id: 'g1', name: 'Back' }),
      mcpOrigin,
    );
    await tick();
    const [prompt] = queue.prompts();
    expect(prompt).toMatchObject({
      id: 'p1',
      kind: 'confirm',
      name: 'Web',
      groupName: 'Back',
      shown: true,
      meta: {
        source: 'element_confirm',
        runOrigin: mcpOrigin,
        groupId: 'g1',
      },
    });
    expect(queue.getContext('t1')?.requestedBy).toEqual({
      label: 'Claude Code',
      verified: true,
    });
  });

  it('tells the dialog who launched the run and why it asks', async () => {
    const cases = [
      [mcpOrigin, 'Claude Code (IA)'],
      [{ via: 'schedule' as const }, 'su programación'],
      [{ via: 'startup' as const }, 'el arranque de DevBar'],
      [{ via: 'user' as const }, 'ti'],
    ] as const;
    for (const [origin, label] of cases) {
      const { queue } = harness();
      void queue.confirmIfNeeded(
        makeCommand({
          confirm: true,
          confirmSecs: 10,
          confirmReason: 'Borra la base local',
        }),
        makeGroup({ id: 'g1' }),
        origin,
      );
      await tick();
      expect(queue.getContext('t1')).toMatchObject({
        launchedBy: label,
        confirmReason: 'Borra la base local',
      });
    }
  });

  it('leaves the reason out when the item gives none', async () => {
    const { queue } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: 10 }),
      makeGroup({ id: 'g1' }),
    );
    await tick();
    expect(queue.getContext('t1')).not.toHaveProperty('confirmReason');
    expect(queue.getContext('t1')?.launchedBy).toBe('ti');
  });

  it('answers a shown prompt for a client and closes its window', async () => {
    const { queue, windows, answered } = harness();
    const started = queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null }),
      makeGroup(),
      mcpOrigin,
    );
    await tick();
    const by = {
      kind: 'client' as const,
      clientId: 'c1',
      clientName: 'Claude Code',
      reason: 'needed for the task',
    };
    expect(queue.answerPrompt('p1', { decision: 'confirm' }, by)).toBe(
      'applied',
    );
    await expect(started).resolves.toBe(true);
    expect(windows[0]?.win.closed).toBe(true);
    expect(answered).toEqual(['p1']);
    expect(queue.answerPrompt('p1', { decision: 'cancel' }, by)).toBe(
      'already_answered',
    );
  });

  it('answers a prompt still waiting behind another one without showing it', async () => {
    const { queue, windows } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null, name: 'First' }),
      makeGroup(),
    );
    const second = queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null, name: 'Second' }),
      makeGroup(),
      mcpOrigin,
    );
    await tick();
    expect(queue.prompts().map((p) => [p.name, p.shown])).toEqual([
      ['First', true],
      ['Second', false],
    ]);
    queue.answerPrompt('p2', { decision: 'cancel' }, { kind: 'user' });
    await expect(second).resolves.toBe(false);
    queue.resolveConfirm('t1', 'cancel');
    await tick();
    expect(windows).toHaveLength(1);
  });

  it('asks a choice, refuses an option it does not offer and takes a valid one', async () => {
    const { queue } = harness();
    const { id, outcome } = queue.ask(askInput());
    await tick();
    const by = { kind: 'user' as const };
    expect(
      queue.answerPrompt(id, { decision: 'confirm', value: 'qa' }, by),
    ).toBe('invalid_answer');
    expect(
      queue.answerPrompt(id, { decision: 'confirm', value: 'prod' }, by),
    ).toBe('applied');
    await expect(outcome).resolves.toMatchObject({
      decision: 'confirm',
      value: 'prod',
      by,
    });
  });

  it('takes a text answer typed in the window', async () => {
    const { queue } = harness();
    const { outcome } = queue.ask(
      askInput({ kind: 'text', options: [], defaultValue: 'main' }),
    );
    await tick();
    queue.resolveConfirm('t1', 'confirm', { value: 'feature/x' });
    await expect(outcome).resolves.toMatchObject({
      value: 'feature/x',
      by: { kind: 'user' },
    });
  });

  it('uses the default value when an ask runs out of time', async () => {
    const { queue, timers } = harness();
    const { outcome } = queue.ask(askInput({ secs: 30 }));
    expect(timers[0]?.ms).toBe(30_000);
    timers[0]?.fire();
    await expect(outcome).resolves.toMatchObject({
      decision: 'confirm',
      value: 'dev',
      by: { kind: 'timeout' },
    });
  });

  it('counts an ask down from when it was asked, not from when it shows', async () => {
    const { queue, clock } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null }),
      makeGroup(),
    );
    await tick();
    queue.ask(askInput({ secs: 30 }));
    clock.now += 20_000;
    queue.resolveConfirm('t1', 'cancel');
    await tick();
    expect(queue.getContext('t2')?.secs).toBe(10);
  });

  it('gives the user a guaranteed minimum after a client escalates', async () => {
    const { queue, timers, clock, pushed } = harness();
    const { id } = queue.ask(askInput({ secs: 30 }));
    await tick();
    clock.now += 25_000;
    const by = { clientId: 'c1', clientName: 'Claude Code' };
    expect(queue.escalatePrompt(id, by, 'Prefiero que decidas tú', 60)).toBe(
      true,
    );
    expect(queue.escalatePrompt(id, by, 'otra vez', 60)).toBe(false);
    expect(timers[0]?.cleared).toBe(true);
    expect(timers.at(-1)?.ms).toBe(60_000);
    expect(pushed.at(-1)).toEqual({
      token: 't1',
      secs: 60,
      note: 'Prefiero que decidas tú',
    });
    expect(queue.prompt(id)?.meta.escalated).toEqual({
      ...by,
      note: 'Prefiero que decidas tú',
    });
  });

  it('extends a shown element confirmation countdown when escalated', async () => {
    const { queue, timers, clock } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: 10 }),
      makeGroup(),
      { via: 'schedule' },
    );
    await tick();
    clock.now += 8_000;
    queue.escalatePrompt(
      'p1',
      { clientId: 'c1', clientName: 'Claude Code' },
      'dudas',
      60,
    );
    expect(timers.at(-1)?.ms).toBe(60_000);
    expect(queue.prompt('p1')?.deadline).toBe(clock.now + 60_000);
  });

  it('keeps the minimum for an escalated confirmation still waiting in line', async () => {
    const { queue, timers, windows } = harness();
    queue.ask(askInput({ secs: 30 }));
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: 10 }),
      makeGroup(),
      { via: 'schedule' },
    );
    await tick();
    expect(windows).toHaveLength(1);
    queue.escalatePrompt(
      'p2',
      { clientId: 'c1', clientName: 'Claude Code' },
      'dudas',
      60,
    );
    queue.answerPrompt('p1', { decision: 'cancel' }, { kind: 'user' });
    await tick();
    expect(windows).toHaveLength(2);
    expect(timers.at(-1)?.ms).toBe(60_000);
  });

  it('cancels a prompt whose asker went away', async () => {
    const { queue, windows } = harness();
    const { id, outcome } = queue.ask(askInput());
    await tick();
    expect(queue.cancelPrompt(id)).toBe(true);
    await expect(outcome).resolves.toMatchObject({
      decision: 'cancel',
      by: { kind: 'gone' },
    });
    expect(windows[0]?.win.closed).toBe(true);
    expect(queue.prompts()).toEqual([]);
  });

  it('drops queued pipeline prompts on a pipeline cancel', async () => {
    const { queue } = harness();
    void queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null }),
      makeGroup(),
    );
    const script = queue.confirmScript(
      {
        name: 'vpn',
        command: 'connect',
        args: [],
        confirmSecs: null,
        confirmOnTimeout: 'cancel',
      },
      makeGroup(),
    );
    await tick();
    queue.cancelConfirm();
    await expect(script).resolves.toBe(false);
    expect(queue.prompts()).toHaveLength(1);
  });

  it('files a workflow node confirmation as an element confirmation', async () => {
    const { queue } = harness();
    void queue.confirmNode(
      makeCommand({ confirm: true, confirmSecs: 10, name: 'Web' }),
      makeGroup({ id: 'g1', name: 'Back' }),
      mcpOrigin,
    );
    await tick();
    expect(queue.prompts()[0]?.meta).toMatchObject({
      source: 'element_confirm',
      runOrigin: mcpOrigin,
      groupId: 'g1',
    });
  });

  it('cancels shown and queued workflow node confirmations on a pipeline cancel', async () => {
    const { queue, windows } = harness();
    const manual = queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmSecs: null }),
      makeGroup(),
    );
    const shown = queue.confirmNode(
      makeCommand({ confirm: true, confirmSecs: null, name: 'A' }),
      makeGroup(),
    );
    const queued = queue.confirmNode(
      makeCommand({ confirm: true, confirmSecs: null, name: 'B' }),
      makeGroup(),
    );
    await tick();
    queue.resolveConfirm('t1', 'confirm');
    await expect(manual).resolves.toBe(true);
    await tick();
    expect(windows).toHaveLength(2);
    queue.cancelConfirm();
    await expect(shown).resolves.toBe(false);
    await expect(queued).resolves.toBe(false);
    expect(queue.prompts()).toEqual([]);
  });

  it('skips a workflow node confirmation the element does not ask for', async () => {
    const { queue, windows } = harness();
    await expect(
      queue.confirmNode(makeCommand({ confirm: false }), makeGroup()),
    ).resolves.toBe(true);
    expect(windows).toHaveLength(0);
  });

  it('tells prompt subscribers when a prompt is queued and answered', async () => {
    const { queue } = harness();
    const seen: number[] = [];
    queue.onPromptsChange(() => seen.push(queue.prompts().length));
    const { id } = queue.ask(askInput());
    queue.answerPrompt(id, { decision: 'cancel' }, { kind: 'user' });
    await tick();
    expect(seen[0]).toBe(1);
    expect(seen.at(-1)).toBe(0);
  });
});
