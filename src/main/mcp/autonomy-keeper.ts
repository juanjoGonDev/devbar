import type { McpClient } from '../../ipc-contract/mcp-api.js';
import type { ClientStore } from './client-store.js';

const MAX_TIMER_MS = 2 ** 31 - 1;

type AutonomyEnd = 'expired' | 'session' | 'stopped';

export interface AutonomyKeeperDeps {
  clients: Pick<ClientStore, 'list' | 'get' | 'update' | 'onChange'>;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  started?(client: McpClient): void;
  ended?(client: McpClient, why: AutonomyEnd): void;
}

export interface AutonomyKeeper {
  presence: { opened(clientId: string): void; closed(clientId: string): void };
  stop(): void;
}

export function createAutonomyKeeper(deps: AutonomyKeeperDeps): AutonomyKeeper {
  const sessions = new Map<string, number>();
  const wasOn = new Map<string, boolean>();
  let timer: unknown = null;
  let ending: AutonomyEnd | null = null;

  const end = (client: McpClient, why: AutonomyEnd): void => {
    ending = why;
    try {
      deps.clients.update(client.id, { autonomy: { enabled: false } });
    } finally {
      ending = null;
    }
  };

  const plan = (): void => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    const now = deps.now();
    let next = Number.POSITIVE_INFINITY;
    for (const client of deps.clients.list()) {
      const { enabled, until } = client.autonomy;
      if (!enabled || until === null) continue;
      if (until <= now) end(client, 'expired');
      else next = Math.min(next, until);
    }
    if (Number.isFinite(next))
      timer = deps.setTimer(plan, Math.min(MAX_TIMER_MS, next - now));
  };

  for (const client of deps.clients.list())
    wasOn.set(client.id, client.autonomy.enabled);

  const stopFollowing = deps.clients.onChange((client) => {
    const before = wasOn.get(client.id) ?? false;
    const after = deps.clients.get(client.id)?.autonomy.enabled ?? false;
    wasOn.set(client.id, after);
    if (!before && after) deps.started?.(client);
    if (before && !after) deps.ended?.(client, ending ?? 'stopped');
    if (ending === null) plan();
  });
  plan();

  return {
    presence: {
      opened: (clientId) => {
        sessions.set(clientId, (sessions.get(clientId) ?? 0) + 1);
      },
      closed: (clientId) => {
        const left = Math.max(0, (sessions.get(clientId) ?? 0) - 1);
        sessions.set(clientId, left);
        if (left > 0) return;
        const client = deps.clients.get(clientId);
        if (
          client?.autonomy.enabled &&
          client.autonomy.duration === 'session_ends'
        )
          end(client, 'session');
      },
    },
    stop: () => {
      stopFollowing();
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
}
