import type { IpcMainInvokeEvent } from 'electron';
import type * as configStoreModule from '../../config-store.js';
import {
  makeActionId,
  makeCommandId,
  makePreScriptId,
} from '../../compound-id.js';
import type { WorkflowTrigger } from '../../domain-types.js';
import type { WorkflowEntry } from '../../ipc-contract.js';
import type { WorkflowRunner } from '../../workflow-runner.js';
import {
  ipcBooleanField,
  ipcRecord,
  ipcString,
  ipcStringField,
  type IpcRegistrar,
} from '../ipc-validators.js';

/**
 * The workflows over IPC: their configuration (list, save, create, delete,
 * enable, the startup trigger), their runs (run, stop, retry, run state, the
 * logs window on a script) and the tray-only group visibility the same
 * screens set. A script's output is its own log buffer, read like any other
 * (`logs:get`). Each
 * handler narrows its payload; every write broadcasts. Validation of a whole
 * workflow happens in the store (src/workflows.ts): a refused one throws its
 * user-facing reason back to the renderer and nothing is stored.
 */

export interface WorkflowsIpcDeps {
  configStore: Pick<
    typeof configStoreModule,
    | 'saveWorkflow'
    | 'createWorkflow'
    | 'deleteWorkflow'
    | 'setWorkflowEnabled'
    | 'makeStartupWorkflow'
    | 'setGroupHiddenInTray'
  >;
  workflowRunner: Pick<
    WorkflowRunner,
    'run' | 'stop' | 'retryFrom' | 'runStates' | 'runState' | 'isRunning'
  >;
  /** The list rows the renderers show (see state-snapshot.ts). */
  workflowEntries: () => WorkflowEntry[];
  broadcast: () => void;
  /** The logs window, on one process id. */
  openLogs: (processId: string) => void;
}

type LogTarget = { processId: string } | { workflowId: string };

function ipcLogTarget(value: unknown): LogTarget {
  const raw = ipcRecord(value, 'ref');
  const group = (): string => ipcString(raw.groupId, 'groupId');
  switch (raw.kind) {
    case undefined:
    case 'script':
      return {
        processId: makePreScriptId(
          group(),
          ipcString(raw.scriptId, 'scriptId'),
        ),
      };
    case 'action':
      return {
        processId: makeActionId(group(), ipcString(raw.actionId, 'actionId')),
      };
    case 'command':
      return {
        processId: makeCommandId(
          group(),
          ipcString(raw.commandId, 'commandId'),
        ),
      };
    case 'workflow':
      return { workflowId: ipcString(raw.workflowId, 'workflowId') };
    default:
      throw new TypeError('Invalid IPC ref.kind: unknown node kind');
  }
}

/** Only the shape: `createWorkflow` normalizes the rest of the trigger. */
function ipcTrigger(value: unknown): WorkflowTrigger {
  const raw = ipcRecord(value, 'trigger');
  ipcString(raw.kind, 'trigger.kind');
  return raw as unknown as WorkflowTrigger;
}

export function registerWorkflowsIpc(
  ipc: IpcRegistrar,
  deps: WorkflowsIpcDeps,
): void {
  const { configStore, workflowRunner: runner, broadcast } = deps;
  const workflowId = (payload: unknown): string =>
    ipcStringField(payload, 'workflowId');
  /** Runs a store write and broadcasts only once it went through. */
  const write = <T>(apply: () => T): T => {
    const result = apply();
    broadcast();
    return result;
  };

  ipc.handle('workflows:list', () => deps.workflowEntries());
  ipc.handle('workflows:save', (_e: IpcMainInvokeEvent, payload: unknown) =>
    write(() => configStore.saveWorkflow(ipcRecord(payload).workflow)),
  );
  ipc.handle('workflows:create', (_e: IpcMainInvokeEvent, payload: unknown) => {
    const raw = ipcRecord(payload);
    const name = ipcString(raw.name, 'name');
    const trigger = ipcTrigger(raw.trigger);
    return write(() => configStore.createWorkflow(name, trigger));
  });
  ipc.handle('workflows:delete', (_e: IpcMainInvokeEvent, payload: unknown) => {
    const id = workflowId(payload);
    // Never orphan a run: its scripts would keep going with no workflow.
    if (runner.isRunning(id)) runner.stop(id);
    write(() => configStore.deleteWorkflow(id));
    return { ok: true };
  });
  ipc.handle(
    'workflows:setEnabled',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const id = workflowId(payload);
      const enabled = ipcBooleanField(payload, 'enabled');
      return write(() => configStore.setWorkflowEnabled(id, enabled));
    },
  );
  ipc.handle(
    'workflows:makeStartup',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const id = workflowId(payload);
      return write(() => configStore.makeStartupWorkflow(id));
    },
  );

  // ── Runs ─────────────────────────────────────────────────────────────
  // A run from a window is always a manual one: it is what asks first when
  // the workflow says so.
  ipc.handle('workflows:run', (_e: IpcMainInvokeEvent, payload: unknown) =>
    runner.run(workflowId(payload), 'manual'),
  );
  ipc.handle('workflows:stop', (_e: IpcMainInvokeEvent, payload: unknown) =>
    runner.stop(workflowId(payload)),
  );
  ipc.handle(
    'workflows:retryFrom',
    (_e: IpcMainInvokeEvent, payload: unknown) =>
      runner.retryFrom(workflowId(payload), ipcStringField(payload, 'blockId')),
  );
  ipc.handle('workflows:runState', () => runner.runStates());
  ipc.handle(
    'workflows:openLog',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = ipcRecord(payload);
      const target =
        raw.ref !== null && raw.ref !== undefined
          ? ipcLogTarget(raw.ref)
          : { workflowId: workflowId(payload) };
      if ('processId' in target) {
        deps.openLogs(target.processId);
        return { ok: true };
      }
      const state = runner.runState(target.workflowId);
      if (!state) return { ok: false, error: 'not_run' };
      deps.openLogs(state.aggregatorId);
      return { ok: true };
    },
  );

  // ── Groups in the tray ───────────────────────────────────────────────
  ipc.handle(
    'groups:setHiddenInTray',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const groupId = ipcStringField(payload, 'groupId');
      const hidden = ipcBooleanField(payload, 'hidden');
      return write(() => configStore.setGroupHiddenInTray(groupId, hidden));
    },
  );
}
