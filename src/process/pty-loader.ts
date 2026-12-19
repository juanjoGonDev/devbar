import { createRequire } from 'node:module';
import type * as NodePty from 'node-pty';
import type { PtyModule } from './pty-child.js';

const PTY_PACKAGE = 'node-pty';

let cached: PtyModule | null | undefined;

export function unpackedPath(resolved: string): string {
  return resolved.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

function loadUnpacked(name: string): unknown {
  const local = createRequire(import.meta.url);
  return local(unpackedPath(local.resolve(name)));
}

export function loadPty(
  load: (name: string) => unknown = loadUnpacked,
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
