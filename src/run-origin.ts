export type RunOrigin =
  | { via: 'user' }
  | { via: 'schedule' }
  | { via: 'startup' }
  | { via: 'mcp'; clientId: string; clientName: string; callId: string };

export const USER_ORIGIN: RunOrigin = { via: 'user' };
export const SCHEDULE_ORIGIN: RunOrigin = { via: 'schedule' };
export const STARTUP_ORIGIN: RunOrigin = { via: 'startup' };
