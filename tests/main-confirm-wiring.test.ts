import { afterEach, describe, expect, it } from 'vitest';
import {
  confirmQueueFor,
  type StopConfirmHost,
} from '../src/main/confirm-wiring.js';
import { createWindowRegistry } from '../src/main/renderer-bus.js';
import type { ConfirmQueue } from '../src/main/confirm-queue.js';
import { makeCommand, makeGroup } from './helpers/main-fakes.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function setup(services: StopConfirmHost | null = null) {
  const registry = createWindowRegistry(() => null);
  const opened: { token: string; tall: boolean; quiet?: boolean }[] = [];
  const sent: [string, unknown][] = [];
  const queue = confirmQueueFor(registry, services, {
    windows: () => ({
      ensurePrescriptConfirmWindow: (token, tall, quiet) => {
        opened.push({ token, tall, ...(quiet ? { quiet } : {}) });
        const win = {
          isDestroyed: () => false,
          close: () => undefined,
          webContents: {
            send: (channel: string, payload: unknown) =>
              sent.push([channel, payload]),
          },
        };
        registry.prescriptConfirm.set(token, win as never);
        return win;
      },
    }),
    logo: () => 'logo',
    running: () => new Set() as never,
  });
  return { queue, opened, sent };
}

const input = (message: string) => ({
  kind: 'confirm' as const,
  name: 'acción Limpiar',
  message,
  secs: 60,
  onTimeout: 'cancel' as const,
  groupName: 'Back',
  requestedBy: { label: 'acción Limpiar', verified: true },
  meta: {
    source: 'process_ask' as const,
    runOrigin: null,
    groupId: 'g1',
    verified: true,
  },
});

describe('src/main/confirm-wiring.ts', () => {
  let queue: ConfirmQueue | null = null;
  afterEach(() => {
    for (const prompt of queue?.prompts() ?? []) queue?.cancelPrompt(prompt.id);
    queue = null;
  });

  it('opens a tall window for a question with a message', async () => {
    const ctx = setup();
    queue = ctx.queue;
    ctx.queue.ask(input('Se borrarán 2 GB'));
    await settle();
    expect(ctx.opened).toEqual([
      { token: expect.any(String) as string, tall: true },
    ]);
  });

  it('opens a tall window for an element confirmation that explains itself', async () => {
    const ctx = setup();
    queue = ctx.queue;
    void ctx.queue.confirmIfNeeded(
      makeCommand({ confirm: true, confirmReason: 'Borra la base' }),
      makeGroup(),
    );
    await settle();
    expect(ctx.opened).toEqual([
      { token: expect.any(String) as string, tall: true },
    ]);
  });

  it('asks before a command that asks first runs its stop command, and no one else', async () => {
    const group = makeGroup();
    const gated = makeCommand({ id: 'c1', confirm: true });
    const open = makeCommand({ id: 'c2', confirm: false });
    const services: StopConfirmHost = {
      resolveTarget: (id) => ({
        kind: 'command',
        group,
        target: id === 'cmd:g1:c1' ? gated : open,
      }),
      external: { confirmStop: null },
    };
    const ctx = setup(services);
    queue = ctx.queue;

    await expect(
      services.external.confirmStop?.('cmd:g1:c2', 'docker compose down'),
    ).resolves.toBe(true);
    void services.external.confirmStop?.('cmd:g1:c1', 'docker compose down');
    await settle();

    expect(ctx.opened).toHaveLength(1);
    expect(ctx.queue.prompts()[0]).toMatchObject({
      title: '¿Detener «' + gated.name + '» con su comando de parada?',
      command: 'docker compose down',
    });
    expect(ctx.queue.pending()[0]).toMatchObject({
      title: '¿Detener «' + gated.name + '» con su comando de parada?',
      confirmLabel: 'Detener',
    });
  });

  it('ties its stop command question to whoever asked for the stop', async () => {
    const group = makeGroup();
    const gated = makeCommand({ id: 'c1', confirm: true });
    const services: StopConfirmHost = {
      resolveTarget: () => ({ kind: 'command', group, target: gated }),
      external: { confirmStop: null },
    };
    const ctx = setup(services);
    queue = ctx.queue;

    void services.external.confirmStop?.(
      'cmd:g1:c1',
      'docker compose down',
      undefined,
      { via: 'schedule' },
    );
    await settle();

    expect(ctx.queue.prompts()[0]?.meta.runOrigin).toEqual({ via: 'schedule' });
  });

  it('opens a terminal notice without taking the keyboard from what the user types', async () => {
    const ctx = setup();
    queue = ctx.queue;
    ctx.queue.ask({
      ...input('Overwrite? (y/n)'),
      kind: 'choice',
      options: ['y', 'n'],
      meta: { ...input('').meta, source: 'terminal_prompt' },
    });
    await settle();
    expect(ctx.opened[0]).toMatchObject({ quiet: true });
  });

  it('opens a detected password prompt without taking the keyboard either', async () => {
    const ctx = setup();
    queue = ctx.queue;
    ctx.queue.ask({
      ...input('Password:'),
      kind: 'text',
      meta: { ...input('').meta, source: 'terminal_prompt', secret: true },
    });
    await settle();
    expect(ctx.opened[0]).toMatchObject({ quiet: true });
  });

  it('pushes the new context to the open window when a question is escalated', async () => {
    const ctx = setup();
    queue = ctx.queue;
    const { id } = ctx.queue.ask(input('Se borrarán 2 GB'));
    await settle();
    ctx.queue.escalatePrompt(
      id,
      { clientId: 'c1', clientName: 'Claude Code' },
      'Decide tú',
      60,
    );
    expect(ctx.sent.at(-1)?.[0]).toBe('prescriptConfirm:context');
    expect(ctx.sent.at(-1)?.[1]).toMatchObject({
      escalation: { by: 'Claude Code', note: 'Decide tú' },
    });
  });
});
