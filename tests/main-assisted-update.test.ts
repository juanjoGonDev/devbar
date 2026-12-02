import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import {
  runAssistedUpdate,
  type AssistedUpdateDeps,
} from '../src/main/assisted-update.js';
import { createPhaseStore } from '../src/main/update-phase.js';
import type { AvailableUpdate } from '../src/domain-types.js';
import type { UpdatePhase } from '../src/ipc-contract.js';

const update: AvailableUpdate = {
  version: '1.3.0',
  url: 'https://github.test/releases/v1.3.0',
  dmgUrl: 'https://github.test/DevBar-1.3.0-macos-arm64.dmg',
  zipUrl: null,
  setupUrl: null,
  appImageUrl: null,
  debUrl: 'https://github.test/DevBar-1.3.0-linux-x64.deb',
};
const downloadedDmg = path.join(
  '/Users/me/Downloads',
  'DevBar-1.3.0-macos-arm64.dmg',
);

function harness(overrides: Partial<AssistedUpdateDeps> = {}) {
  const calls: string[] = [];
  const toasts: { kind: string; message: string }[] = [];
  const deps: AssistedUpdateDeps = {
    repo: { owner: 'o', repo: 'r' },
    platform: 'darwin',
    arch: 'arm64',
    downloadsDir: () => '/Users/me/Downloads',
    downloadFile: (_url, dest, options) => {
      calls.push(`download:${dest}`);
      options?.onProgress?.({ received: 1, total: 2 });
      return Promise.resolve(dest);
    },
    fetchReleaseSha256: () =>
      Promise.resolve(new Map([['DevBar-1.3.0-macos-arm64.dmg', 'hash']])),
    verifySha256: () => Promise.resolve(true),
    messageBox: () => Promise.resolve({ response: 1 }),
    openPath: () => Promise.resolve(''),
    openExternal: (url) => calls.push(`external:${url}`),
    showBannerNotification: () => calls.push('banner'),
    toast: (kind, message) => toasts.push({ kind, message }),
    markUpdateExit: () => calls.push('markUpdateExit'),
    quitAfter: (ms) => calls.push(`quit:${ms}`),
    removeFile: (target) => calls.push(`remove:${target}`),
    ...overrides,
  };
  const phases: UpdatePhase[] = [];
  const phase = createPhaseStore((next) => phases.push(next));
  return {
    deps,
    calls,
    toasts,
    phases,
    phase,
    run: (target: AvailableUpdate) => runAssistedUpdate(deps, target, phase),
  };
}

describe('src/main/assisted-update.ts', () => {
  describe('runAssistedUpdate', () => {
    it('downloads, verifies, opens the installer and quits on macOS', async () => {
      const h = harness();
      await expect(h.run(update)).resolves.toEqual({
        ok: true,
        path: downloadedDmg,
        quitting: true,
      });
      expect(h.calls).toContain('markUpdateExit');
      expect(h.calls).toContain('quit:1200');
    });

    it('does nothing when the user declines the dialog', async () => {
      const h = harness({ messageBox: () => Promise.resolve({ response: 0 }) });
      await expect(h.run(update)).resolves.toEqual({
        ok: false,
        cancelled: true,
      });
      expect(h.calls).toEqual([]);
    });

    it('reports a dialog that could not be shown', async () => {
      const h = harness({
        messageBox: () => Promise.reject(new Error('no window')),
      });
      await expect(h.run(update)).resolves.toEqual({
        ok: false,
        error: 'no window',
      });
    });

    it('opens the release page when this platform has no artifact', async () => {
      const h = harness();
      await expect(
        h.run({ ...update, dmgUrl: null, debUrl: null }),
      ).resolves.toEqual({ ok: true, opened: 'page' });
      expect(h.calls).toEqual([`external:${update.url}`]);
    });

    it('falls back to the release page when the download fails', async () => {
      const h = harness({
        downloadFile: () => Promise.reject(new Error('ECONNRESET')),
      });
      await expect(h.run(update)).resolves.toMatchObject({
        ok: false,
        error: 'ECONNRESET',
        fellBack: true,
      });
      expect(h.toasts[0]?.kind).toBe('error');
    });

    it('neither complains nor opens the page when the quit aborts the download', async () => {
      const h = harness({
        downloadFile: () =>
          Promise.reject(
            Object.assign(new Error('The operation was aborted'), {
              name: 'AbortError',
              code: 'ABORT_ERR',
            }),
          ),
      });
      await expect(h.run(update)).resolves.toEqual({
        ok: false,
        cancelled: true,
      });
      expect(h.toasts).toEqual([]);
      expect(h.calls.some((c) => c.startsWith('external:'))).toBe(false);
      // The quit is no failure to show either.
      expect(h.phases.map((p) => p.state)).not.toContain('download-failed');
    });

    it('deletes the artifact and falls back when the manifest is missing', async () => {
      const h = harness({ fetchReleaseSha256: () => Promise.resolve(null) });
      const result = await h.run(update);
      expect(result).toMatchObject({ fellBack: true });
      expect(h.calls).toContain(`remove:${downloadedDmg}`);
    });

    it('never opens an artifact whose digest does not match', async () => {
      const h = harness({ verifySha256: () => Promise.resolve(false) });
      const result = await h.run(update);
      expect(result).toMatchObject({ fellBack: true });
      expect(h.toasts[0]?.message).toMatch(/Integridad/);
    });

    it('opens the release page when the macOS mount fails, rather than stranding the user', async () => {
      const h = harness({ openPath: () => Promise.resolve('no mountable') });
      await expect(h.run(update)).resolves.toMatchObject({
        ok: false,
        error: 'no mountable',
        fellBack: true,
      });
      expect(h.calls).toContain(`external:${update.url}`);
      expect(h.calls).not.toContain('markUpdateExit');
    });

    it('reports a Windows installer that would not start, without opening the page', async () => {
      const h = harness({
        platform: 'win32',
        arch: 'x64',
        openPath: () => Promise.resolve('blocked'),
        fetchReleaseSha256: () =>
          Promise.resolve(
            new Map([['DevBar-1.3.0-win-x64-setup.exe', 'hash']]),
          ),
      });
      const windowsUpdate = {
        ...update,
        setupUrl: 'https://github.test/DevBar-1.3.0-win-x64-setup.exe',
      };
      await expect(h.run(windowsUpdate)).resolves.toMatchObject({
        ok: false,
        fellBack: true,
      });
      expect(h.calls).not.toContain(`external:${update.url}`);
    });

    it('walks the phases with progress on the way to the installer', async () => {
      const h = harness();
      await h.run(update);
      expect(h.phases.map((p) => p.state)).toEqual([
        'downloading',
        'downloading',
        'verifying',
        'restarting',
      ]);
      expect(h.phases[1]).toMatchObject({ received: 1, total: 2 });
    });

    it('leaves the failure visible in the phase, not only in a toast', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({
        downloadFile: () => Promise.reject(new Error('ECONNRESET')),
      });
      await h.run(update);
      expect(h.phase.get()).toEqual({
        state: 'download-failed',
        version: '1.3.0',
        reason: 'ECONNRESET',
      });
      vi.restoreAllMocks();
    });

    it('marks an installer that would not open as an install failure', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({ openPath: () => Promise.resolve('no mountable') });
      await h.run(update);
      expect(h.phase.get()).toEqual({
        state: 'install-failed',
        version: '1.3.0',
        reason: 'no mountable',
        path: downloadedDmg,
        command: null,
      });
      vi.restoreAllMocks();
    });
  });
});
