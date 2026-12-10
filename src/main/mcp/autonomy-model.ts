import type {
  McpAutonomy,
  McpAutonomyDuration,
  McpAutonomyOperation,
  McpAutonomyPatch,
  McpClient,
} from '../../ipc-contract/mcp-api.js';

export const AUTONOMY_DURATIONS: readonly McpAutonomyDuration[] = [
  '30m',
  '2h',
  '8h',
  'devbar_quits',
  'session_ends',
  'indefinite',
];

export const AUTONOMY_OPERATIONS: readonly McpAutonomyOperation[] = [
  'mcp_confirm',
  'element_confirm',
  'prescript_confirm',
  'process_ask',
];

const TIMED: Partial<Record<McpAutonomyDuration, number>> = {
  '30m': 30 * 60_000,
  '2h': 2 * 3_600_000,
  '8h': 8 * 3_600_000,
};

const HOUR_MS = 3_600_000;

export function autonomyOff(): McpAutonomy {
  return {
    enabled: false,
    duration: '2h',
    since: null,
    until: null,
    groups: 'all',
    operations: [...AUTONOMY_OPERATIONS],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function durationOf(value: unknown): McpAutonomyDuration {
  return AUTONOMY_DURATIONS.includes(value as McpAutonomyDuration)
    ? (value as McpAutonomyDuration)
    : '2h';
}

function operationsOf(value: unknown): McpAutonomyOperation[] {
  if (!Array.isArray(value)) return [...AUTONOMY_OPERATIONS];
  return AUTONOMY_OPERATIONS.filter((op) => value.includes(op));
}

function groupsOf(value: unknown): 'all' | string[] {
  if (!Array.isArray(value)) return 'all';
  return [
    ...new Set(value.filter((id): id is string => typeof id === 'string')),
  ];
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const DIES_WITH_APP: ReadonlySet<McpAutonomyDuration> = new Set([
  'devbar_quits',
  'session_ends',
]);

export function normalizeAutonomy(value: unknown, now: number): McpAutonomy {
  if (!isRecord(value)) return autonomyOff();
  const duration = durationOf(value.duration);
  const until = finiteOrNull(value.until);
  const stillOn =
    value.enabled === true &&
    !DIES_WITH_APP.has(duration) &&
    (until === null || until > now);
  return {
    enabled: stillOn,
    duration,
    since: stillOn ? finiteOrNull(value.since) : null,
    until: stillOn ? until : null,
    groups: groupsOf(value.groups),
    operations: operationsOf(value.operations),
  };
}

function untilFor(
  duration: McpAutonomyDuration,
  now: number,
  maxHours: number,
): number | null {
  const timed = TIMED[duration];
  if (timed !== undefined) return now + timed;
  return maxHours > 0 ? now + maxHours * HOUR_MS : null;
}

export function patchAutonomy(
  current: McpAutonomy,
  patch: McpAutonomyPatch,
  now: number,
  maxHours: number,
): McpAutonomy {
  const next: McpAutonomy = {
    ...current,
    duration: patch.duration ?? current.duration,
    groups:
      patch.groups === undefined ? current.groups : groupsOf(patch.groups),
    operations:
      patch.operations === undefined
        ? current.operations
        : operationsOf(patch.operations),
  };
  const turningOn = patch.enabled === true;
  const restart =
    turningOn || (current.enabled && patch.duration !== undefined);
  if (patch.enabled === false)
    return { ...next, enabled: false, since: null, until: null };
  if (!restart) return next;
  return {
    ...next,
    enabled: true,
    since: now,
    until: untilFor(next.duration, now, maxHours),
  };
}

export function autonomyActive(client: McpClient | null, now: number): boolean {
  if (client?.status !== 'allowed') return false;
  const { enabled, until } = client.autonomy;
  return enabled && (until === null || until > now);
}

export function autonomyAllows(
  client: McpClient,
  operation: McpAutonomyOperation,
): boolean {
  return client.autonomy.operations.includes(operation);
}

export function autonomyCovers(
  client: McpClient,
  operation: McpAutonomyOperation,
  groupId: string | null,
): boolean {
  const { autonomy } = client;
  if (!autonomyAllows(client, operation)) return false;
  if (groupId === null)
    return client.groups === 'all' && autonomy.groups === 'all';
  const visible = client.groups === 'all' || client.groups.includes(groupId);
  const scoped = autonomy.groups === 'all' || autonomy.groups.includes(groupId);
  return visible && scoped;
}
