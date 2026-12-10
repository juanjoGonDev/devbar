import type { RunOrigin } from '../run-origin.js';

export type SpawnEnvHook = (
  processId: string,
  origin: RunOrigin,
) => Record<string, string>;

export class SpawnOrigins {
  private readonly origins = new Map<string, RunOrigin>();
  private hook: SpawnEnvHook | null = null;

  setHook(hook: SpawnEnvHook | null): void {
    this.hook = hook;
  }

  originOf(processId: string): RunOrigin | null {
    return this.origins.get(processId) ?? null;
  }

  envFor(processId: string, origin: RunOrigin): Record<string, string> {
    this.origins.set(processId, origin);
    return this.hook?.(processId, origin) ?? {};
  }
}
