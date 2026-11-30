import type { DetectedPort, ProcessStatus } from '../../src/domain-types.js';
import type { GroupState } from '../../src/ipc-contract.js';
import { stuckStopping } from '../log-status.js';

/**
 * What the settings window knows about each group's live processes: main's
 * last `GroupState` snapshot (read once at boot, then every `onUpdate`). The
 * group editor only reads it — how many items are in progress, which branch
 * the folder is on, whether one item is running — and never writes back.
 */
export interface GroupRuntime {
  set(states: readonly GroupState[]): void;
  /** Commands and actions of the group that are starting or running. */
  runningCount(groupId: string): number;
  /** Those asked to stop and not gone yet. */
  stoppingCount(groupId: string): number;
  /** Of those, the ones whose stop gave up: something of them is left. */
  stuckCount(groupId: string): number;
  /** The folder's checked-out branch, or null when main reports none. */
  branch(groupId: string): string | null;
  /** Starting, running or stopping: not settled yet. */
  isRunning(groupId: string, itemId: string): boolean;
  isStopping(groupId: string, itemId: string): boolean;
  isStuck(groupId: string, itemId: string): boolean;
  /** The ports a command listens on now, primary first; [] when none. */
  ports(groupId: string, commandId: string): readonly DetectedPort[];
}

type Status = ProcessStatus | 'idle' | undefined;

function inProgress(status: Status): boolean {
  return status === 'running' || status === 'starting';
}

const stopping = (status: Status): boolean => status === 'stopping';
const unsettled = (status: Status): boolean =>
  inProgress(status) || stopping(status);

export function createGroupRuntime(): GroupRuntime {
  const byGroup = new Map<string, GroupState>();

  function idsWhere(groupId: string, test: (s: Status) => boolean): string[] {
    const found = byGroup.get(groupId);
    if (!found) return [];
    return [
      ...(found.commands ?? [])
        .filter((c) => test(c.status))
        .map((c) => c.commandId),
      ...(found.actions ?? [])
        .filter((a) => test(a.status))
        .map((a) => a.actionId),
    ];
  }

  /** Only a service's stop can get stuck: an action has no job. */
  const stuckIds = (groupId: string): string[] =>
    (byGroup.get(groupId)?.commands ?? [])
      .filter(stuckStopping)
      .map((c) => c.commandId);

  return {
    set: (states) => {
      byGroup.clear();
      for (const entry of states) byGroup.set(entry.groupId, entry);
    },
    runningCount: (groupId) => idsWhere(groupId, inProgress).length,
    stoppingCount: (groupId) => idsWhere(groupId, stopping).length,
    stuckCount: (groupId) => stuckIds(groupId).length,
    branch: (groupId) => byGroup.get(groupId)?.currentBranch ?? null,
    isRunning: (groupId, itemId) =>
      idsWhere(groupId, unsettled).includes(itemId),
    isStopping: (groupId, itemId) =>
      idsWhere(groupId, stopping).includes(itemId),
    isStuck: (groupId, itemId) => stuckIds(groupId).includes(itemId),
    ports: (groupId, commandId) =>
      byGroup
        .get(groupId)
        ?.commands?.find((command) => command.commandId === commandId)?.ports ??
      [],
  };
}
