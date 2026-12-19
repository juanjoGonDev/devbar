export type RunOrigin =
  | { via: 'user' }
  | { via: 'schedule' }
  | { via: 'startup' }
  | { via: 'mcp'; clientId: string; clientName: string; callId: string };

export const USER_ORIGIN: RunOrigin = { via: 'user' };
export const SCHEDULE_ORIGIN: RunOrigin = { via: 'schedule' };
export const STARTUP_ORIGIN: RunOrigin = { via: 'startup' };

export function launcherLabel(runOrigin: RunOrigin | null): string {
  if (!runOrigin || runOrigin.via === 'user') return 'ti';
  if (runOrigin.via === 'mcp') return `${runOrigin.clientName} (IA)`;
  return runOrigin.via === 'schedule'
    ? 'su programación'
    : 'el arranque de DevBar';
}

export const launchNote = (origin: RunOrigin): string =>
  origin.via === 'user' ? '' : ` · lanzado por ${launcherLabel(origin)}`;
