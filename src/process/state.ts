/**
 * The bookkeeping shapes `ProcessManager` keeps per process id, plus the
 * pure helpers over them.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  Action,
  Command,
  GlobalSettings,
  Group,
  LogEntry,
  LogLevel,
  PreScript,
  ProcessState,
} from '../domain-types.js';
import { parseProcessId } from '../compound-id.js';
import { launchNote, type RunOrigin } from '../run-origin.js';

export const DEFAULT_LOG_BUFFER_LIMIT = 2000;

/** A line DevBar itself writes into a service's log. */
export function sysLine(line: string, level: LogLevel | null = null): LogEntry {
  return { ts: Date.now(), stream: 'sys', level, line };
}

/** The first line of a run: what starts, where, and who launched it. */
export const startLine = (
  description: string,
  cwd: string,
  origin: RunOrigin,
): LogEntry =>
  sysLine(`▶ start: ${description}  (cwd=${cwd})${launchNote(origin)}`);

export interface ConfigStoreLike {
  getGroup(id: string): Group | null;
  listGroups(): Group[];
  getGlobalSettings(): GlobalSettings;
}

/** `ProcessState` plus the two fields that must never leave the manager. */
export interface InternalState extends ProcessState {
  child: ChildProcessWithoutNullStreams | null;
  logLimit: number;
}

export type ResolvedTarget =
  | { group: Group; target: Command; kind: 'command' }
  | { group: Group; target: Action; kind: 'action' }
  | { group: Group; target: PreScript; kind: 'prescript' };

export interface ProcessEntry extends ProcessState {
  group: Group;
  target: Command | Action;
  kind: 'command' | 'action';
}

export interface ProcessManagerEvents {
  log: [payload: { id: string; entry: LogEntry }];
  terminal: [payload: { id: string; data: string; end: number }];
  'terminal:input': [id: string];
  'terminal:end': [id: string];
  change: [state: InternalState];
  'action:done': [
    payload: {
      processId: string;
      code: number | null;
      group: Group;
      target: Action | PreScript;
    },
  ];
}

export function defaultState(id: string): InternalState {
  return {
    id,
    status: 'stopped',
    warnCount: 0,
    errorCount: 0,
    lastError: null,
    startedAt: null,
    lastExitCode: null,
    lastFinishedAt: null,
    child: null,
    logLimit: DEFAULT_LOG_BUFFER_LIMIT,
  };
}

/** Everything outside the manager may see — never `child` or `logLimit`. */
function publicState(state: InternalState): ProcessState {
  const {
    id,
    status,
    warnCount,
    errorCount,
    lastError,
    startedAt,
    lastExitCode,
    lastFinishedAt,
  } = state;
  return {
    id,
    status,
    warnCount,
    errorCount,
    lastError,
    startedAt,
    lastExitCode,
    lastFinishedAt,
  };
}

/** The group and command, action or pre-script a process id names. */
export function resolveTarget(
  configStore: Pick<ConfigStoreLike, 'getGroup'>,
  processId: unknown,
): ResolvedTarget | null {
  const parsed = parseProcessId(processId);
  if (parsed.kind === 'unknown' || parsed.kind === 'preAggregator') return null;
  const group = configStore.getGroup(parsed.groupId);
  if (!group) return null;
  if (parsed.kind === 'command') {
    const target = group.commands.find((c) => c.id === parsed.commandId);
    return target ? { group, target, kind: 'command' } : null;
  }
  if (parsed.kind === 'action') {
    const target = group.actions.find((a) => a.id === parsed.actionId);
    return target ? { group, target, kind: 'action' } : null;
  }
  const target = group.preScripts.find((s) => s.id === parsed.scriptId);
  return target ? { group, target, kind: 'prescript' } : null;
}

export function processEntries(
  configStore: Pick<ConfigStoreLike, 'listGroups'>,
  stateOf: (id: string) => InternalState,
): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const group of configStore.listGroups()) {
    for (const command of group.commands)
      entries.push({
        ...publicState(stateOf(`cmd:${group.id}:${command.id}`)),
        group,
        target: command,
        kind: 'command',
      });
    for (const action of group.actions)
      entries.push({
        ...publicState(stateOf(`act:${group.id}:${action.id}`)),
        group,
        target: action,
        kind: 'action',
      });
  }
  return entries;
}

export function runningOf(
  entries: readonly ProcessEntry[],
  kind: ProcessEntry['kind'],
  outside: (id: string) => boolean = () => false,
): string[] {
  return entries
    .filter((e) => e.kind === kind && e.status === 'running' && !outside(e.id))
    .map((e) => e.id);
}

export function logLimitOf(
  resolved: ResolvedTarget,
  configStore: Pick<ConfigStoreLike, 'getGlobalSettings'>,
): number {
  if (resolved.kind === 'command' && resolved.target.maxLogLines != null)
    return resolved.target.maxLogLines;
  return (
    configStore.getGlobalSettings().maxLogLines || DEFAULT_LOG_BUFFER_LIMIT
  );
}
