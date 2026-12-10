import { createRequire } from 'node:module';
import type * as NodePty from 'node-pty';
import type { PtyModule } from './pty-child.js';

const PTY_PACKAGE = 'node-pty';

let cached: PtyModule | null | undefined;

export function loadPty(
  load: (name: string) => unknown = createRequire(import.meta.url),
): PtyModule | null {
  if (cached !== undefined) return cached;
  try {
    const loaded = load(PTY_PACKAGE) as Partial<typeof NodePty> | null;
    cached = typeof loaded?.spawn === 'function' ? (loaded as PtyModule) : null;
  } catch {
    cached = null;
  }
  return cached;
}

export function resetPtyCache(): void {
  cached = undefined;
}
