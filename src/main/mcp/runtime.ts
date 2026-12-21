import { parseProcessId } from '../../compound-id.js';
import type { Group, LogEntry, ProcessState } from '../../domain-types.js';
import type {
  GroupState,
  WorkflowEntry,
  WorkflowRunState,
} from '../../ipc-contract.js';
import type { WindowRegistry } from '../renderer-bus.js';
import { record } from '../remote/validate.js';
import type { RunOrigin } from '../../run-origin.js';
import {
  createRuntimeActions,
  type RuntimeActions,
  type RuntimeActionsDeps,
} from '../runtime-actions.js';

/**
 * Everything the MCP tools read and drive, assembled from collaborators
 * main.ts already has — the same process manager, confirmation gate,
 * runtime actions and snapshots the windows and «Control remoto» use, so an
 * assistant can never start something a window could not, nor skip a
 * command's own «Confirmar antes de arrancar».
 */

type Outcome = { ok: boolean; error?: string | undefined };

/** A command, action or workflow run that started (`running`) or ended. */
export type RunEvent =
  | {
      kind: 'command' | 'action';
      groupId: string;
      id: string;
      running: boolean;
    }
  | { kind: 'workflow'; id: string; running: boolean };

/** A process on its way: started, running or stopping. */
const LIVE: ReadonlySet<string> = new Set(['starting', 'running', 'stopping']);

export interface McpRuntime {
  listGroups(): Group[];
  groupStates(): GroupState[];
  workflowEntries(): WorkflowEntry[];
  workflowRunState(workflowId: string): WorkflowRunState | null;
  /** The group's git branch, asked now: the snapshots never carry it. */
  currentBranch(groupId: string): Promise<string | null>;
  logs(processId: string): readonly LogEntry[];
  processState(
    processId: string,
  ): Pick<
    ProcessState,
    'status' | 'lastExitCode' | 'lastFinishedAt' | 'startedAt'
  >;
  startProcess: RuntimeActions['startProcess'];
  stopProcess: RuntimeActions['stopProcess'];
  runAction: RuntimeActions['runAction'];
  /** Resolves when the run ends. */
  runWorkflow(workflowId: string, origin?: RunOrigin): Promise<unknown>;
  stopWorkflow(workflowId: string): Outcome;
  /** Groups or workflows changed (status, ports, config): the bus' pulse. */
  onChange(listener: (what: 'groups' | 'workflows') => void): () => void;
  /** A command, action or workflow run started or ended. */
  onRun(listener: (run: RunEvent) => void): () => void;
}

/** The slice of main.ts's collaborators this is built from. */
export interface McpRuntimeWiring extends Omit<
  RuntimeActionsDeps,
  'processManager' | 'workflowRunner'
> {
  configStore: RuntimeActionsDeps['configStore'];
  processManager: Omit<RuntimeActionsDeps['processManager'], 'getState'> & {
    getLogs(id: string): LogEntry[];
    getState(id: string): ProcessState;
    on(
      event: 'change',
      listener: (state: { id: string; status: string }) => void,
    ): unknown;
  };
  workflowRunner: RuntimeActionsDeps['workflowRunner'] & {
    runState(workflowId: string): WorkflowRunState | null;
  };
  snapshots: {
    snapshotGroupStates(): GroupState[];
    workflowEntries(): WorkflowEntry[];
  };
  registry: WindowRegistry;
}

/** Turns state pushes into run starts and ends: each once, per run. */
function runTracker(listeners: Set<(run: RunEvent) => void>) {
  const live = new Set<string>();
  return (key: string, running: boolean, run: RunEvent): void => {
    if (running === live.has(key)) return;
    if (running) live.add(key);
    else live.delete(key);
    for (const listener of listeners) listener(run);
  };
}

export function mcpRuntime(app: McpRuntimeWiring): McpRuntime {
  const actions = createRuntimeActions(app);
  const listeners = new Set<(what: 'groups' | 'workflows') => void>();
  const runListeners = new Set<(run: RunEvent) => void>();
  const tracked = runTracker(runListeners);
  app.processManager.on('change', ({ id, status }) => {
    const parsed = parseProcessId(id);
    const running = LIVE.has(status);
    if (parsed.kind === 'command')
      tracked(id, running, {
        kind: 'command',
        groupId: parsed.groupId,
        id: parsed.commandId,
        running,
      });
    else if (parsed.kind === 'action')
      tracked(id, running, {
        kind: 'action',
        groupId: parsed.groupId,
        id: parsed.actionId,
        running,
      });
  });
  // The MCP sessions hear the renderer stream as one more bus listener.
  app.registry.listeners.add({
    send: (channel, payload) => {
      const run = channel === 'workflows:runState' ? record(payload) : null;
      if (run && typeof run.workflowId === 'string') {
        const running = run.status === 'running';
        tracked(`workflow:${run.workflowId}`, running, {
          kind: 'workflow',
          id: run.workflowId,
          running,
        });
      }
      const what =
        channel === 'groups:update'
          ? 'groups'
          : channel === 'workflows:update'
            ? 'workflows'
            : null;
      if (what) for (const listener of listeners) listener(what);
    },
  });
  return {
    listGroups: () => app.configStore.listGroups(),
    groupStates: () => app.snapshots.snapshotGroupStates(),
    workflowEntries: () => app.snapshots.workflowEntries(),
    workflowRunState: (id) => app.workflowRunner.runState(id),
    currentBranch: async (groupId) => {
      // git owns its failures (ok: false); a rejection reads the same way.
      const answer = record(
        await actions.currentBranch(groupId).catch(() => null),
      );
      return answer?.ok === true && typeof answer.branch === 'string'
        ? answer.branch
        : null;
    },
    logs: (id) => app.processManager.getLogs(id),
    processState: (id) => app.processManager.getState(id),
    startProcess: (id, origin) => actions.startProcess(id, origin),
    stopProcess: (id, origin) => actions.stopProcess(id, origin),
    runAction: (groupId, actionId, origin) =>
      actions.runAction(groupId, actionId, origin),
    runWorkflow: (id, origin) => actions.runWorkflow(id, origin),
    stopWorkflow: (id) => actions.stopWorkflow(id),
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onRun: (listener) => {
      runListeners.add(listener);
      return () => runListeners.delete(listener);
    },
  };
}
