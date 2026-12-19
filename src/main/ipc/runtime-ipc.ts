import type { IpcMainInvokeEvent } from 'electron';
import {
  ipcBooleanField,
  ipcConfirmDecision,
  ipcLaterAt,
  ipcRecord,
  ipcString,
  ipcStringField,
  type IpcRegistrar,
} from '../ipc-validators.js';
import type { PrescriptConfirmContext } from '../../ipc-contract.js';
import type { ConfirmDecision } from '../ipc-validators.js';
import {
  createRuntimeActions,
  type RuntimeActionsDeps,
} from '../runtime-actions.js';

/**
 * Starting and stopping things over IPC: commands, actions, the confirmation
 * dialog, and the branch switch (workflow runs are in workflows-ipc.ts). Each handler narrows its payload and hands
 * it to src/main/runtime-actions.ts — the same module «Control remoto» calls —
 * so a start from a window and one from a phone cannot diverge.
 */

export interface RuntimeIpcDeps extends RuntimeActionsDeps {
  confirms: RuntimeActionsDeps['confirms'] & {
    getContext: (token: string) => PrescriptConfirmContext | null;
    resolveConfirm: (
      token: string,
      decision: ConfirmDecision,
      extras?: { at?: number; resume?: boolean; value?: string },
    ) => void;
  };
}

const MAX_PROMPT_VALUE = 4000;

export function registerRuntimeIpc(
  ipc: IpcRegistrar,
  deps: RuntimeIpcDeps,
): void {
  const runtime = createRuntimeActions(deps);

  ipc.handle('actions:run', (_e: IpcMainInvokeEvent, payload: unknown) =>
    runtime.runAction(
      ipcStringField(payload, 'groupId'),
      ipcStringField(payload, 'actionId'),
    ),
  );

  ipc.handle(
    'prescriptConfirm:getContext',
    (_e: IpcMainInvokeEvent, rawToken: unknown) =>
      deps.confirms.getContext(ipcString(rawToken, 'token')),
  );
  ipc.handle(
    'prescriptConfirm:resolve',
    (_e: IpcMainInvokeEvent, payload: unknown) => {
      const raw = ipcRecord(payload);
      const token = ipcString(raw.token, 'token');
      const decision = ipcConfirmDecision(raw.decision);
      const resume =
        raw.resume === undefined ? undefined : ipcBooleanField(raw, 'resume');
      if (decision === 'later')
        deps.confirms.resolveConfirm(token, decision, {
          at: ipcLaterAt(raw.at),
          resume: resume ?? true,
        });
      else if (resume !== undefined)
        deps.confirms.resolveConfirm(token, decision, { resume });
      else if (typeof raw.value === 'string')
        deps.confirms.resolveConfirm(token, decision, {
          value: raw.value.slice(0, MAX_PROMPT_VALUE),
        });
      else deps.confirms.resolveConfirm(token, decision);
      return { ok: true };
    },
  );

  ipc.handle('process:start', (_e: IpcMainInvokeEvent, rawProcessId: unknown) =>
    runtime.startProcess(ipcString(rawProcessId, 'processId')),
  );
  ipc.handle('process:stop', (_e: IpcMainInvokeEvent, rawProcessId: unknown) =>
    runtime.stopProcess(ipcString(rawProcessId, 'processId')),
  );

  // ── Git group-level ────────────────────────────────────────────────────
  ipc.handle(
    'git:listBranches',
    (_e: IpcMainInvokeEvent, rawGroupId: unknown) =>
      runtime.listBranches(ipcString(rawGroupId, 'groupId')),
  );
  ipc.handle(
    'git:currentBranch',
    (_e: IpcMainInvokeEvent, rawGroupId: unknown) =>
      runtime.currentBranch(ipcString(rawGroupId, 'groupId')),
  );
  ipc.handle('git:switchBranch', (_e: IpcMainInvokeEvent, payload: unknown) =>
    runtime.switchBranch(
      ipcStringField(payload, 'groupId'),
      ipcStringField(payload, 'branch'),
    ),
  );
}
