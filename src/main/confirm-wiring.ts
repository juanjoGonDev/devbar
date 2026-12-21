import type { ExternalLifecycle } from '../process/external-lifecycle.js';
import type { PrescriptConfirmContext } from '../ipc-contract.js';
import type { RunningSet } from '../session-resume.js';
import { createConfirmQueue, type ConfirmQueue } from './confirm-queue.js';
import type { ConfirmWindowLike } from './confirm-queue-types.js';
import type { WindowRegistry } from './renderer-bus.js';
import type { ResolvedTarget } from '../process/state.js';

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

export interface StopConfirmHost {
  resolveTarget(id: unknown): ResolvedTarget | null;
  external: {
    confirmStop: ExternalLifecycle['confirmStop'];
  };
}

export function confirmQueueFor(
  registry: WindowRegistry,
  services: StopConfirmHost | null,
  wiring: ConfirmWiring,
): ConfirmQueue {
  const queue = createConfirmQueue({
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
  if (services)
    services.external.confirmStop = (id, line, signal, origin) => {
      const resolved = services.resolveTarget(id);
      if (resolved?.kind !== 'command') return Promise.resolve(true);
      return queue.confirmIfNeeded(
        resolved.target,
        resolved.group,
        origin,
        line,
        signal,
      );
    };
  return queue;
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
