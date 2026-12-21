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
export const SIBLING_LIVE = 'otro comando del grupo sigue en marcha';
const SIBLING_KEPT =
  'no se ha ejecutado el comando de parada de otro comando del grupo';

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
): Promise<string | null> {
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
    if (result.cancelled === true) return SIBLING_KEPT;
    if (processManager.getState(pid).status !== 'stopped') return SIBLING_LIVE;
  }
  const left = singleModeSiblings(
    group,
    processId,
    (pid) => processManager.getState(pid).status,
  );
  return left.length === 0 ? null : SIBLING_LIVE;
}
