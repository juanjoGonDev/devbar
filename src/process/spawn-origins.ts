import type { RunOrigin } from '../run-origin.js';

export interface SpawnExtras {
  env: Record<string, string>;
  pathDir?: string;
  release?: () => void;
}

export type SpawnEnvHook = (
  processId: string,
  origin: RunOrigin,
) => SpawnExtras;

export class SpawnOrigins {
  private readonly origins = new Map<string, RunOrigin>();
  private hook: SpawnEnvHook | null = null;

  setHook(hook: SpawnEnvHook | null): void {
    this.hook = hook;
  }

  originOf(processId: string): RunOrigin | null {
    return this.origins.get(processId) ?? null;
  }

  extrasFor(processId: string, origin: RunOrigin): SpawnExtras {
    this.origins.set(processId, origin);
    return this.hook?.(processId, origin) ?? { env: {} };
  }
}
