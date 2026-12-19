import { makeCommandId } from '../compound-id.js';
import type { Group } from '../domain-types.js';

interface SiblingStopper {
  getState(processId: string): { status: string };
  stop(processId: string): Promise<unknown>;
}

const LIVE = ['running', 'stopping'];

export function singleModeSiblings(
  group: Group,
  processId: string,
  statusOf: (processId: string) => string,
): string[] {
  if (group.mode !== 'single') return [];
  return group.commands
    .map((command) => makeCommandId(group.id, command.id))
    .filter((pid) => pid !== processId && LIVE.includes(statusOf(pid)));
}

export async function stopSingleModeSiblings(
  group: Group,
  processId: string,
  processManager: SiblingStopper,
): Promise<void> {
  const siblings = singleModeSiblings(
    group,
    processId,
    (pid) => processManager.getState(pid).status,
  );
  for (const pid of siblings) await processManager.stop(pid);
}
