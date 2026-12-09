import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { harness, update, updatesDir } from './helpers/updater-harness.js';
import { UnsupportedSystemError } from '../src/self-update-macos.js';

/**
 * Staged, and the install modal that staging opens on its own already
 * answered (with whatever `h.confirm.answer` held), so a test's own apply is
 * the next question.
 */
async function stagedAndAsked(h: ReturnType<typeof harness>): Promise<void> {
  await vi.waitFor(() => expect(h.asked.length).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('src/main/updater.ts', () => {
  describe('status', () => {
    it('starts with nothing known and the running version', () => {
      const h = harness();
      expect(h.updater.status()).toEqual({
        available: null,
        staged: null,
        lastCheckAt: null,
        currentVersion: '1.2.0',
        phase: { state: 'idle' },
        scheduledInstall: null,
      });
      expect(h.updater.available()).toBeNull();
      expect(h.updater.staged()).toBeNull();
    });

    it('pushes the same shape to the renderers', () => {
      const h = harness();
      h.updater.broadcastStatus();
      expect(h.statuses[0]).toMatchObject({ currentVersion: '1.2.0' });
    });
  });

  describe('runUpdateCheck', () => {
    it('remembers the release and stages it when an in-place update is possible', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      const result = await h.updater.runUpdateCheck();
      expect(result.available).toEqual(update);
      expect(result.lastCheckAt).toEqual(expect.any(String));
      await vi.waitFor(() =>
        expect(h.calls).toContain(`stage:${path.join(updatesDir, '1.3.0')}`),
      );
      await vi.waitFor(() =>
        expect(h.notices.at(-1)).toMatch(/Reinicia para instalarla/),
      );
      log.mockRestore();
    });

    it('skips the automatic check while automatic updates are off', async () => {
      const checkForUpdate = vi.fn(() => Promise.resolve(update));
      const h = harness({ autoUpdate: () => false, checkForUpdate });
      const result = await h.updater.runUpdateCheck();
      expect(checkForUpdate).not.toHaveBeenCalled();
      expect(result.available).toBeNull();
      expect(result.lastCheckAt).toBeNull();
    });

    it('does not download a release found after the switch went off mid-check', async () => {
      let auto = true;
      const h = harness({
        autoUpdate: () => auto,
        checkForUpdate: () => {
          auto = false;
          return Promise.resolve(update);
        },
      });
      const result = await h.updater.runUpdateCheck();
      expect(result.available).toEqual(update);
      expect(h.calls.some((call) => call.startsWith('stage:'))).toBe(false);
      expect(h.calls).not.toContain('mkdir');
    });

    it('still checks when the user asks while automatic updates are off', async () => {
      const h = harness({
        autoUpdate: () => false,
        stageableAsset: () => null,
      });
      const result = await h.updater.runUpdateCheck({ manual: true });
      expect(result.available).toEqual(update);
    });

    it('records no update when GitHub has nothing newer', async () => {
      const h = harness({ checkForUpdate: () => Promise.resolve(null) });
      await h.updater.runUpdateCheck();
      expect(h.updater.available()).toBeNull();
    });

    it('notifies instead of staging when the install shape cannot swap', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();
      expect(h.banners).toEqual(['v1.3.0 disponible.']);
    });

    it('notifies at most once per launch from the automatic loop', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();
      await h.updater.runUpdateCheck();
      expect(h.banners).toHaveLength(1);
    });

    it('notifies again on a manual check', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();
      await h.updater.runUpdateCheck({ manual: true });
      expect(h.banners).toHaveLength(2);
    });

    it('stays quiet while the config window is focused', async () => {
      const h = harness({
        stageableAsset: () => null,
        configFocused: () => true,
      });
      await h.updater.runUpdateCheck({ manual: true });
      expect(h.banners).toEqual([]);
    });

    it('lets a simulated update own the slot', async () => {
      const h = harness();
      h.updater.setSimulatedUpdate({ ...update, version: '9.9.9' });
      await h.updater.runUpdateCheck();
      expect(h.updater.available()?.version).toBe('9.9.9');
      expect(h.calls).not.toContain('download');
    });

    it('hands the slot back when the simulation is released', async () => {
      const h = harness();
      h.updater.setSimulatedUpdate({ ...update, version: '9.9.9' });
      h.updater.setSimulatedUpdate(null);
      await h.updater.runUpdateCheck();
      expect(h.updater.available()?.version).toBe('1.3.0');
    });
  });

  describe('staging', () => {
    it('aborts and warns when the integrity manifest cannot be fetched', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({ fetchReleaseSha256: () => Promise.resolve(null) });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.banners.at(-1)).toMatch(/No se pudo preparar v1.3.0/),
      );
      expect(h.updater.staged()).toBeNull();
      expect(h.updater.status().phase).toMatchObject({
        state: 'verify-failed',
        reason: 'no se pudo obtener SHA256SUMS.txt',
      });
      warn.mockRestore();
    });

    it('aborts when the digest does not match', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const h = harness({ verifySha256: () => Promise.resolve(false) });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.banners.at(-1)).toMatch(/No se pudo preparar v1.3.0/),
      );
      expect(String(error.mock.calls[0]?.[0])).toMatch(
        /^\[updates\] verify-failed v1.3.0: el hash/,
      );
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('does not re-pull a version that already failed this session', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({ verifySha256: () => Promise.resolve(false) });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(h.banners).toHaveLength(1));
      await h.updater.runUpdateCheck({ manual: true });
      expect(h.calls.filter((call) => call === 'download')).toHaveLength(1);
      warn.mockRestore();
      vi.restoreAllMocks();
    });

    it('reports the download progress and ends ready to restart', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(h.updater.staged()).not.toBeNull());
      expect(h.phases).toContainEqual({
        state: 'downloading',
        version: '1.3.0',
        received: 50,
        total: 100,
      });
      expect(h.updater.status().phase).toEqual({
        state: 'ready-to-install',
        version: '1.3.0',
        path: '/staged',
        install: 'restart',
        command: null,
      });
      vi.restoreAllMocks();
    });

    it('makes a failed staging visible even after the launch notice', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({
        stageDownloadedArtifact: () =>
          Promise.reject(new Error('la descarga no parece un AppImage válido')),
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase).toMatchObject({
          state: 'download-failed',
          reason:
            'no se pudo preparar: la descarga no parece un AppImage válido',
        }),
      );
      expect(h.banners.at(-1)).toMatch(/No se pudo preparar v1.3.0/);
      vi.restoreAllMocks();
    });

    it('never retries through the .dmg a release this Mac cannot launch', async () => {
      // «Reintentar» lands in applyUpdate, which falls back to the assisted
      // .dmg when nothing is staged: that route never runs the system check.
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const reason =
        'v1.3.0 necesita macOS 13.0 o posterior y este Mac tiene macOS 12.7.4';
      const messageBox = vi.fn(() => Promise.resolve({ response: 1 }));
      const h = harness({
        messageBox,
        stageDownloadedArtifact: () =>
          Promise.reject(new UnsupportedSystemError(reason)),
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('download-failed'),
      );
      await expect(h.updater.applyUpdate()).resolves.toEqual({
        ok: false,
        error: reason,
      });
      expect(messageBox, 'no assisted .dmg download').not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('keeps a staging failure in the pane while config is focused', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = harness({
        verifySha256: () => Promise.resolve(false),
        configFocused: () => true,
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('verify-failed'),
      );
      expect(h.banners).toEqual([]);
      vi.restoreAllMocks();
    });

    it('always deletes the downloaded archive', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.removed).toContain(
          path.join(updatesDir, 'DevBar-1.3.0-macos-arm64.zip'),
        ),
      );
      log.mockRestore();
    });

    it('prunes the older staged version but keeps the new one', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.removed).toContain(path.join(updatesDir, '1.2.0')),
      );
      expect(h.dirs.get(updatesDir)).toContain('1.3.0');
      expect(h.dirs.get(updatesDir)).not.toContain('1.2.0');
      log.mockRestore();
    });

    it('checks every five minutes until stopped', async () => {
      vi.useFakeTimers();
      try {
        let checks = 0;
        const h = harness({
          checkForUpdate: () => {
            checks += 1;
            return Promise.resolve(null);
          },
        });
        h.updater.startCheckLoop({ on: () => undefined });
        h.updater.startCheckLoop({ on: () => undefined }); // one loop, however often it is started
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(checks).toBe(2);
        h.updater.stop();
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(checks).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('aborts an in-flight download once stopped for the quit', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const signals: (AbortSignal | undefined)[] = [];
      const h = harness({
        downloadFile: (_url, dest, options) => {
          signals.push(options?.signal);
          return Promise.resolve(dest);
        },
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]?.aborted).toBe(false);
      h.updater.stop();
      expect(signals[0]?.aborted).toBe(true);
      log.mockRestore();
    });

    it('treats a download the quit aborted as no failure', async () => {
      const abort = Object.assign(new Error('The operation was aborted'), {
        name: 'AbortError',
        code: 'ABORT_ERR',
      });
      let downloads = 0;
      const h = harness({
        downloadFile: (_url, dest) => {
          downloads += 1;
          return downloads === 1
            ? Promise.reject(abort)
            : Promise.resolve(dest);
        },
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(downloads).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.banners).toEqual([]);
      // Not marked as failed: the next check may stage it again.
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(downloads).toBe(2));
      log.mockRestore();
    });

    it('keeps the dir a locked staging fell back to out of the prune', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness({
        stageDownloadedArtifact: (input) => {
          // The version dir was held open, so the copy went to a sibling.
          const fallback = `${input.destDir}-1700000000000`;
          h.dirs.set(updatesDir, [
            ...(h.dirs.get(updatesDir) ?? []),
            path.basename(input.destDir),
            path.basename(fallback),
          ]);
          return Promise.resolve({
            version: input.version,
            appPath: path.join(fallback, 'DevBar-setup.exe'),
          });
        },
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.removed).toContain(path.join(updatesDir, '1.2.0')),
      );
      expect(h.dirs.get(updatesDir)).toContain('1.3.0-1700000000000');
      log.mockRestore();
    });

    it('survives an unreadable updates directory while pruning', () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const h = harness({
        updaterFs: {
          mkdirSync: () => undefined,
          rmSync: () => undefined,
          readdirSync: () => {
            throw new Error('ENOENT');
          },
          isDirectory: () => true,
          readInstalledPlist: () => null,
        },
      });
      expect(() => h.updater.pruneStagedUpdates('1.3.0')).not.toThrow();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('stages a locally built zip through the real announce path', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.stageFromZip('/tmp/DevBar.zip', {
        ...update,
        version: '1.4.0',
      });
      expect(h.updater.available()?.version).toBe('1.4.0');
      expect(h.calls).toContain('extract:/tmp/DevBar.zip');
      expect(h.updater.staged()?.version).toBe('1.4.0');
      expect(h.notices.at(-1)).toMatch(/v1.4.0 lista/);
      expect(h.asked).toEqual(['1.4.0']);
      log.mockRestore();
    });

    it('clears a cached incompatibility only after a local bundle validates', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const reason =
        'v1.3.0 necesita macOS 13.0 o posterior y este Mac tiene macOS 12.7.4';
      let extractionFails = true;
      const h = harness({
        stageDownloadedArtifact: () =>
          Promise.reject(new UnsupportedSystemError(reason)),
        extractUpdate: () =>
          extractionFails
            ? Promise.reject(new Error('malformed local bundle'))
            : Promise.resolve({ version: update.version, appPath: '/staged' }),
      });

      try {
        await h.updater.runUpdateCheck();
        await vi.waitFor(() =>
          expect(h.updater.status().phase).toMatchObject({
            state: 'download-failed',
            version: update.version,
          }),
        );
        await expect(h.updater.applyUpdate()).resolves.toEqual({
          ok: false,
          error: reason,
        });

        await expect(
          h.updater.stageFromZip('/tmp/bad-DevBar.zip', update),
        ).rejects.toThrow('malformed local bundle');
        await expect(h.updater.applyUpdate()).resolves.toEqual({
          ok: false,
          error: reason,
        });

        extractionFails = false;
        await h.updater.stageFromZip('/tmp/DevBar.zip', update);
        await stagedAndAsked(h);
        expect(h.updater.staged()).toMatchObject({
          version: update.version,
          appPath: '/staged',
        });
        h.confirm.answer = 'confirm';
        await expect(h.updater.applyUpdate()).resolves.toEqual({
          ok: true,
          quitting: true,
          inPlace: true,
        });
        expect(h.calls).toContain('spawnSwap');
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  describe('applyUpdate', () => {
    it('refuses when nothing is available', async () => {
      const h = harness();
      await expect(h.updater.applyUpdate()).resolves.toEqual({
        ok: false,
        error: 'no_update',
      });
    });

    it('swaps in place once the matching version is staged', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await stagedAndAsked(h);
      h.confirm.answer = 'confirm';
      await expect(h.updater.applyUpdate()).resolves.toEqual({
        ok: true,
        quitting: true,
        inPlace: true,
      });
      expect(h.calls).toContain('spawnSwap');
      expect(h.calls).toContain('quit:200');
      log.mockRestore();
    });

    it('does nothing when the install modal is declined', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await stagedAndAsked(h);
      await expect(h.updater.applyUpdate()).resolves.toEqual({
        ok: false,
        cancelled: true,
      });
      log.mockRestore();
    });

    it('reports an install modal that could not be shown', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness({
        confirmInstall: (version) => {
          h.asked.push(version);
          return Promise.reject(new Error('no window'));
        },
      });
      await h.updater.runUpdateCheck();
      await stagedAndAsked(h);
      expect(h.banners).toEqual(['No se pudo actualizar: no window']);
      await expect(h.updater.applyUpdate()).resolves.toEqual({
        ok: false,
        error: 'no window',
      });
      log.mockRestore();
    });

    it('reports a swap that could not be spawned', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness({
        spawnSwap: () => {
          throw new Error('permission denied');
        },
      });
      await h.updater.runUpdateCheck();
      await stagedAndAsked(h);
      h.confirm.answer = 'confirm';
      await expect(h.updater.applyUpdate()).resolves.toMatchObject({
        ok: false,
        error: 'permission denied',
      });
      expect(h.toasts[0]?.kind).toBe('error');
      log.mockRestore();
    });

    it('falls back to the assisted flow when nothing is staged', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();
      const result = await h.updater.applyUpdate();
      expect(result).toEqual({ ok: true, opened: 'page' });
    });
  });

  describe('installStagedHeadless', () => {
    it('installs a staged update without asking, for a surface with no dialog', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness();
      await h.updater.runUpdateCheck();
      await stagedAndAsked(h);

      expect(h.updater.canInstallStaged()).toBe(true);
      await expect(h.updater.installStagedHeadless()).resolves.toEqual({
        ok: true,
        quitting: true,
        inPlace: true,
      });
      expect(h.asked, 'only the modal staging opened').toHaveLength(1);
      expect(h.calls).toContain('spawnSwap');
      expect(h.updater.status().phase).toEqual({
        state: 'restarting',
        version: '1.3.0',
      });
      log.mockRestore();
    });

    it('refuses while nothing is staged', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();

      expect(h.updater.canInstallStaged()).toBe(false);
      await expect(h.updater.installStagedHeadless()).resolves.toEqual({
        ok: false,
        error: 'not_staged',
      });
      expect(h.calls).not.toContain('spawnSwap');
    });

    it('refuses when this install cannot be swapped in place', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness({
        canInstallInPlace: (_installed): _installed is string => false,
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() => expect(h.updater.staged()).not.toBeNull());

      expect(h.updater.canInstallStaged()).toBe(false);
      log.mockRestore();
    });
  });

  describe('installedBundleId', () => {
    it('reads the identifier back from the running bundle', () => {
      const h = harness();
      expect(h.updater.installedBundleId()).toBe('dev.devbar.app');
    });

    it('is null in a dev run with no bundle of ours', () => {
      const h = harness({ installedAppPath: () => null });
      expect(h.updater.installedBundleId()).toBeNull();
    });

    it('is null off macOS, where there is no Info.plist', () => {
      const h = harness({ isMac: false });
      expect(h.updater.installedBundleId()).toBeNull();
    });

    it('is null when the plist cannot be read', () => {
      const h = harness({
        updaterFs: {
          mkdirSync: () => undefined,
          rmSync: () => undefined,
          readdirSync: () => [],
          isDirectory: () => true,
          readInstalledPlist: () => null,
        },
      });
      expect(h.updater.installedBundleId()).toBeNull();
    });
  });

  describe('check phases', () => {
    it('says the check failed, with the reason, instead of "up to date"', async () => {
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const h = harness({
        checkForUpdate: () =>
          Promise.reject(new Error('GitHub respondió HTTP 403')),
      });
      const result = await h.updater.runUpdateCheck({ manual: true });
      expect(result.phase).toEqual({
        state: 'check-failed',
        reason: 'GitHub respondió HTTP 403',
      });
      expect(h.phases[0]).toEqual({ state: 'checking' });
      expect(String(error.mock.calls[0]?.[0])).toContain('HTTP 403');
      vi.restoreAllMocks();
    });

    it('logs a check with no network as a warning, never an error that offers a bug report', async () => {
      // Issues #153 and #157: the first check after a boot or a wake runs
      // before the network is up.
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const offline = Object.assign(
        new Error('getaddrinfo ENOTFOUND api.github.com'),
        { code: 'ENOTFOUND' },
      );
      const h = harness({ checkForUpdate: () => Promise.reject(offline) });
      const result = await h.updater.runUpdateCheck();
      expect(result.phase).toEqual({
        state: 'check-failed',
        reason: offline.message,
      });
      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ENOTFOUND'));
      vi.restoreAllMocks();
    });

    it('logs a check with no network as a warning while a failure holds the slot', async () => {
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      let checkFails = false;
      const h = harness({
        verifySha256: () => Promise.resolve(false),
        checkForUpdate: () =>
          checkFails
            ? Promise.reject(
                Object.assign(new Error('getaddrinfo EAI_AGAIN'), {
                  code: 'EAI_AGAIN',
                }),
              )
            : Promise.resolve(update),
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('verify-failed'),
      );
      error.mockClear(); // the verify failure's own line
      checkFails = true;
      await h.updater.runUpdateCheck();
      expect(error).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('keeps the release it already knew about when a later check fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let fail = false;
      const h = harness({
        stageableAsset: () => null,
        checkForUpdate: () =>
          fail ? Promise.reject(new Error('offline')) : Promise.resolve(update),
      });
      await h.updater.runUpdateCheck();
      fail = true;
      await h.updater.runUpdateCheck();
      expect(h.updater.available()?.version).toBe('1.3.0');
      vi.restoreAllMocks();
    });

    it('does not paint over a failure the user still has to see', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let checkFails = false;
      const h = harness({
        verifySha256: () => Promise.resolve(false),
        checkForUpdate: () =>
          checkFails
            ? Promise.reject(new Error('offline'))
            : Promise.resolve(update),
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('verify-failed'),
      );
      checkFails = true;
      await h.updater.runUpdateCheck();
      expect(h.updater.status().phase.state).toBe('verify-failed');
      checkFails = false;
      await h.updater.runUpdateCheck();
      expect(h.updater.status().phase.state).toBe('verify-failed');
      vi.restoreAllMocks();
    });

    it('is available when a release is found that cannot be staged', async () => {
      const h = harness({ stageableAsset: () => null });
      await h.updater.runUpdateCheck();
      expect(h.updater.status().phase).toEqual({
        state: 'available',
        version: '1.3.0',
      });
    });

    it('goes back to idle when nothing is newer', async () => {
      const h = harness({ checkForUpdate: () => Promise.resolve(null) });
      await h.updater.runUpdateCheck();
      expect(h.updater.status().phase).toEqual({ state: 'idle' });
    });
  });
});
