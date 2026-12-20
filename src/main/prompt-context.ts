import type { PrescriptConfirmContext } from '../ipc-contract.js';
import type { ConfirmableScript } from './confirm-queue-types.js';

export function scriptContext(
  script: ConfirmableScript,
  groupName: string | null,
  logo: PrescriptConfirmContext['logo'],
): PrescriptConfirmContext {
  return {
    name: script.name,
    command: [script.command, ...(script.args || [])].join(' ').trim(),
    secs: script.confirmSecs,
    onTimeout: script.confirmOnTimeout,
    logo,
    groupName,
    ...(script.confirmReason ? { confirmReason: script.confirmReason } : {}),
    ...(script.title ? { title: script.title } : {}),
    ...(script.confirmLabel ? { confirmLabel: script.confirmLabel } : {}),
  };
}
