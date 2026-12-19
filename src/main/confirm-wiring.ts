import type { PrescriptConfirmContext } from '../ipc-contract.js';
import type { RunningSet } from '../session-resume.js';
import { createConfirmQueue, type ConfirmQueue } from './confirm-queue.js';
import type { ConfirmWindowLike } from './confirm-queue-types.js';
import type { WindowRegistry } from './renderer-bus.js';

export interface ConfirmWiring {
  windows: () => {
    ensurePrescriptConfirmWindow: (
      token: string,
      tall: boolean,
      quiet: boolean,
    ) => ConfirmWindowLike;
  };
  logo: () => string;
  running: () => RunningSet;
}

export function confirmQueueFor(
  registry: WindowRegistry,
  wiring: ConfirmWiring,
): ConfirmQueue {
  return createConfirmQueue({
    openWindow: (token, context) =>
      wiring
        .windows()
        .ensurePrescriptConfirmWindow(token, isTall(context), isQuiet(context)),
    logo: wiring.logo,
    running: wiring.running,
    contextChanged: (token, context) => {
      const win = registry.prescriptConfirm.get(token);
      if (win && !win.isDestroyed())
        win.webContents.send('prescriptConfirm:context', context);
    },
  });
}

function isQuiet(context: PrescriptConfirmContext): boolean {
  return context.opensInactive === true && context.postpone !== true;
}

function isTall(context: PrescriptConfirmContext): boolean {
  return (
    context.message !== undefined ||
    context.escalation !== undefined ||
    context.confirmReason !== undefined
  );
}
