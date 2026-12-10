import { describe, expect, it } from 'vitest';
import {
  autonomyActive,
  autonomyOff,
  normalizeAutonomy,
  patchAutonomy,
} from '../src/main/mcp/autonomy-model.js';
import { createAutonomyKeeper } from '../src/main/mcp/autonomy-keeper.js';
import { createClientStore } from '../src/main/mcp/client-store.js';
import { watchPromptAnswers } from '../src/main/mcp/prompt-audit.js';
import { createConfirmQueue } from '../src/main/confirm-queue.js';

const HOUR = 3_600_000;

function store(now: { value: number }) {
  const timers: { fn: () => void; ms: number }[] = [];
  let ids = 0;
  const clients = createClientStore({
    read: () => undefined,
    write: () => undefined,
    now: () => now.value,
    newId: () => `c${++ids}`,
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      const index = timers.indexOf(handle as (typeof timers)[number]);
      if (index >= 0) timers.splice(index, 1);
    },
  });
  const client = clients.identify({ name: 'claude-code' });
  clients.approve(client.id);
  return { clients, timers, id: client.id };
}

describe('src/main/mcp/autonomy-model.ts', () => {
  it('starts a timed mode with its deadline', () => {
    const next = patchAutonomy(
      autonomyOff(),
      { enabled: true, duration: '30m' },
      1000,
      0,
    );
    expect(next).toMatchObject({
      enabled: true,
      since: 1000,
      until: 1000 + 30 * 60_000,
    });
  });

  it('caps an indefinite mode with the configured maximum', () => {
    expect(
      patchAutonomy(
        autonomyOff(),
        { enabled: true, duration: 'indefinite' },
        0,
        4,
      ).until,
    ).toBe(4 * HOUR);
    expect(
      patchAutonomy(
        autonomyOff(),
        { enabled: true, duration: 'indefinite' },
        0,
        0,
      ).until,
    ).toBeNull();
  });

  it('does not survive a restart when it lasted until DevBar quit or the session ended', () => {
    for (const duration of ['devbar_quits', 'session_ends'])
      expect(normalizeAutonomy({ enabled: true, duration }, 0).enabled).toBe(
        false,
      );
    expect(
      normalizeAutonomy(
        { enabled: true, duration: 'indefinite', until: null },
        0,
      ).enabled,
    ).toBe(true);
  });

  it('drops a mode whose deadline went by while DevBar was closed', () => {
    expect(
      normalizeAutonomy({ enabled: true, duration: '2h', until: 50 }, 100)
        .enabled,
    ).toBe(false);
  });

  it('is never active for a client that is not allowed', () => {
    const now = { value: 0 };
    const { clients, id } = store(now);
    clients.update(id, { autonomy: { enabled: true } });
    expect(autonomyActive(clients.get(id), 0)).toBe(true);
    clients.revoke(id);
    expect(autonomyActive(clients.get(id), 0)).toBe(false);
    expect(clients.get(id)?.autonomy.enabled).toBe(false);
  });

  it('refuses to turn on for a pending client', () => {
    const now = { value: 0 };
    const { clients } = store(now);
    const other = clients.identify({ name: 'cursor' });
    expect(
      clients.update(other.id, { autonomy: { enabled: true } }),
    ).toMatchObject({ ok: false });
  });
});

describe('src/main/mcp/autonomy-keeper.ts', () => {
  it('turns the mode off when its time runs out and says so', () => {
    const now = { value: 0 };
    const { clients, timers, id } = store(now);
    const events: string[] = [];
    createAutonomyKeeper({
      clients,
      now: () => now.value,
      setTimer: (fn, ms) => {
        const timer = { fn, ms };
        timers.push(timer);
        return timer;
      },
      clearTimer: () => undefined,
      started: (client) => events.push(`start:${client.name}`),
      ended: (client, why) => events.push(`end:${why}`),
    });
    clients.update(id, { autonomy: { enabled: true, duration: '30m' } });
    const timer = timers.at(-1);
    expect(timer?.ms).toBe(30 * 60_000);
    now.value += 30 * 60_000;
    timer?.fn();
    expect(clients.get(id)?.autonomy.enabled).toBe(false);
    expect(events).toEqual(['start:Claude Code', 'end:expired']);
  });

  it('ends a session-bound mode when the last session of that client closes', () => {
    const now = { value: 0 };
    const { clients, id } = store(now);
    const ended: string[] = [];
    const keeper = createAutonomyKeeper({
      clients,
      now: () => now.value,
      setTimer: () => null,
      clearTimer: () => undefined,
      ended: (_client, why) => ended.push(why),
    });
    clients.update(id, {
      autonomy: { enabled: true, duration: 'session_ends' },
    });
    keeper.presence.opened(id);
    keeper.presence.opened(id);
    keeper.presence.closed(id);
    expect(clients.get(id)?.autonomy.enabled).toBe(true);
    keeper.presence.closed(id);
    expect(clients.get(id)?.autonomy.enabled).toBe(false);
    expect(ended).toEqual(['session']);
  });
});

describe('src/main/mcp/prompt-audit.ts', () => {
  function queue() {
    return createConfirmQueue({
      openWindow: () => ({ isDestroyed: () => false, close: () => undefined }),
      logo: () => '',
      newPromptId: () => 'p1',
      setTimer: () => null as never,
      clearTimer: () => undefined,
    });
  }
  const input = {
    kind: 'confirm' as const,
    name: 'Limpiar',
    message: '¿Borrar la caché?',
    secs: 30,
    onTimeout: 'cancel' as const,
    groupName: 'Back',
    requestedBy: { label: 'Back · Limpiar', verified: true },
    meta: {
      source: 'process_ask' as const,
      runOrigin: null,
      groupId: 'back',
      verified: true,
    },
  };

  it('shows a banner when an assistant answers', () => {
    const prompts = queue();
    const banners: string[] = [];
    watchPromptAnswers({
      prompts,
      audit: { record: () => ({}) as never },
      banner: (title, body) => banners.push(`${title} | ${body}`),
    });
    prompts.ask(input);
    prompts.answerPrompt(
      'p1',
      { decision: 'confirm' },
      {
        kind: 'client',
        clientId: 'c1',
        clientName: 'Claude Code',
        reason: 'limpieza pedida',
      },
    );
    expect(banners).toEqual([
      'DevBar — Claude Code respondió | Back › Limpiar: Aceptar. Motivo: limpieza pedida',
    ]);
  });

  it('never repeats the answer to a secret in a banner', () => {
    const prompts = queue();
    const banners: string[] = [];
    watchPromptAnswers({
      prompts,
      audit: { record: () => ({}) as never },
      banner: (title, body) => banners.push(`${title} | ${body}`),
    });
    prompts.ask({
      ...input,
      kind: 'text',
      meta: { ...input.meta, source: 'terminal_prompt', secret: true },
    });
    prompts.answerPrompt(
      'p1',
      { decision: 'confirm', value: 'hunter2' },
      { kind: 'client', clientId: 'c1', clientName: 'X', reason: 'r' },
    );
    expect(banners.join()).not.toContain('hunter2');
  });

  it('logs how an escalated prompt ended, with the note', () => {
    const prompts = queue();
    const records: unknown[] = [];
    watchPromptAnswers({
      prompts,
      audit: { record: (draft) => (records.push(draft), {}) as never },
      banner: () => undefined,
    });
    prompts.ask(input);
    prompts.escalatePrompt(
      'p1',
      { clientId: 'c1', clientName: 'Claude Code' },
      'mejor tú',
      60,
    );
    prompts.answerPrompt('p1', { decision: 'cancel' }, { kind: 'user' });
    expect(records).toEqual([
      expect.objectContaining({
        clientId: 'c1',
        tool: 'escalate_pending',
        result: 'rejected',
        summary: 'Respondido por ti: Cancelar',
        answeredBy: 'user',
        reason: 'mejor tú',
      }),
    ]);
  });

  it('never writes what you typed for an escalated question in the log', () => {
    const prompts = queue();
    const records: { summary?: string }[] = [];
    watchPromptAnswers({
      prompts,
      audit: { record: (draft) => (records.push(draft), {}) as never },
      banner: () => undefined,
    });
    prompts.ask({ ...input, kind: 'text' });
    prompts.escalatePrompt(
      'p1',
      { clientId: 'c1', clientName: 'Claude Code' },
      'mejor tú',
      60,
    );
    prompts.answerPrompt(
      'p1',
      { decision: 'confirm', value: 'token-abc' },
      { kind: 'user' },
    );
    expect(records[0]?.summary).toBe('Respondido por ti: Responder');
  });
});
