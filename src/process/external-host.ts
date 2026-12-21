import { hasCheck, isLauncher, lifecycleOf } from '../command-lifecycle.js';
import type { Command, LogEntry } from '../domain-types.js';
import { expandTilde } from '../path-helper.js';
import type { ExternalHost } from './external-lifecycle.js';
import { resolveSpawnEnv } from './spawn.js';
import type { InternalState, ProcessEntry, ResolvedTarget } from './state.js';

export interface ExternalHostSource {
  resolveTarget(id: unknown): ResolvedTarget | null;
  getState(id: string): InternalState;
  setState(id: string, patch: Partial<InternalState>): InternalState;
  pushLog(id: string, entry: LogEntry): void;
}

export function externalHost(source: ExternalHostSource): ExternalHost {
  return {
    target(id) {
      const resolved = source.resolveTarget(id);
      if (resolved?.kind !== 'command') return null;
      const { group, target } = resolved;
      return {
        lifecycle: lifecycleOf(target),
        cwd: expandTilde(target.cwd || group.path) || process.cwd(),
        env: resolveSpawnEnv(resolved),
        asks: target.confirm === true,
      };
    },
    status: (id) => source.getState(id).status,
    hasChild: (id) => source.getState(id).child !== null,
    update: (id, patch) => void source.setState(id, patch),
    log: (id, entry) => source.pushLog(id, entry),
  };
}

export function checkedLauncherIds(entries: readonly ProcessEntry[]): string[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== 'command') return [];
    const command = entry.target as Command;
    return isLauncher(command) && hasCheck(command) && !command.confirm
      ? [entry.id]
      : [];
  });
}
