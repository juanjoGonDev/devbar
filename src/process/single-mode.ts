import { makeCommandId } from '../compound-id.js';
import type { Group } from '../domain-types.js';
import type { RunOrigin } from '../run-origin.js';

interface SiblingStopper {
  getState(processId: string): { status: string };
  stop(
    processId: string,
    signal?: AbortSignal,
    origin?: RunOrigin,
  ): Promise<{ ok: boolean; cancelled?: boolean | undefined }>;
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
  signal?: AbortSignal,
  origin?: RunOrigin,
): Promise<boolean> {
  const siblings = singleModeSiblings(
    group,
    processId,
    (pid) => processManager.getState(pid).status,
  );
  for (const pid of siblings) {
    const result =
      signal || origin
        ? await processManager.stop(pid, signal, origin)
        : await processManager.stop(pid);
    if (
      result.cancelled === true ||
      processManager.getState(pid).status !== 'stopped'
    )
      return false;
  }
  return (
    singleModeSiblings(
      group,
      processId,
      (pid) => processManager.getState(pid).status,
    ).length === 0
  );
}
