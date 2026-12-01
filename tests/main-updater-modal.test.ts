import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ConfirmAnswer } from '../src/main/confirm-queue.js';
import { harness, update, updatesDir } from './helpers/updater-harness.js';

/**
 * The install modal and what it owns: once a staged copy is announced, the
 * modal asks about it and nothing (a newer release, a phone, a dev-panel
 * simulation, a prune) may change or remove what it asks about meanwhile.
 */
describe('src/main/updater.ts — install modal', () => {
  it('asks with the install modal once the download is ready, and installs nothing until answered', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let answer: (decision: 'confirm' | 'cancel') => void = () => undefined;
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>((resolve) => {
          answer = (decision) =>
            resolve(
              decision === 'confirm'
                ? { decision, resume: true }
                : { decision },
            );
        });
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    expect(h.calls, 'nothing while the modal waits').not.toContain('spawnSwap');
    answer('cancel');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      h.calls.filter(
        (call) =>
          call === 'spawnSwap' ||
          call === 'markUpdateExit' ||
          call.startsWith('quit:'),
      ),
      '«Ahora no» must leave the update waiting',
    ).toEqual([]);
    expect(h.updater.status().phase).toMatchObject({
      state: 'ready-to-install',
    });
    expect(h.notices).toEqual(['v1.3.0 lista. Reinicia para instalarla.']);
    expect(h.banners).toEqual([]);
    log.mockRestore();
  });

  it('restarts and installs once the modal is answered yes', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    h.confirm.answer = 'confirm';
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.calls).toContain('quit:200'));
    expect(h.calls).toContain('spawnSwap');
    log.mockRestore();
  });

  it('postpones the install to the time chosen with «Posponer…»', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    h.confirm.answer = 'later';
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.scheduled()?.version).toBe('1.3.0'));
    expect(h.calls).not.toContain('spawnSwap');
    expect(h.updater.status().scheduledInstall).toEqual(h.scheduled());
    h.updater.cancelScheduledInstall();
    expect(h.updater.status().scheduledInstall).toBeNull();
    h.updater.stop();
    log.mockRestore();
  });

  it('asks nothing about a staged version already scheduled for later', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.setScheduled({ version: '1.3.0', at, resume: true });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() =>
      expect(h.updater.status().phase.state).toBe('ready-to-install'),
    );
    expect(h.asked).toEqual([]);
    expect(h.scheduled()).toEqual({ version: '1.3.0', at, resume: true });
    h.updater.cancelScheduledInstall(); // no timer left behind
    log.mockRestore();
  });

  it('installs nothing on schedule once stopped for the quit, and keeps it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    try {
      const h = harness();
      const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      h.setScheduled({ version: '1.3.0', at, resume: true });
      let wake = (): void => undefined;
      h.updater.startCheckLoop({
        on: (event, listener) => {
          if (event === 'resume') wake = listener;
        },
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('ready-to-install'),
      );
      h.updater.stop();
      wake(); // a resume after the quit began must not rearm it
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      expect(h.calls).not.toContain('spawnSwap');
      expect(h.scheduled()).toEqual({ version: '1.3.0', at, resume: true });
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });

  it('drops a missed install the user declines in the modal that kept it waiting', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    try {
      let answer: (decision: 'cancel') => void = () => undefined;
      const h = harness({
        confirmInstall: (version) => {
          h.asked.push(version);
          return new Promise<ConfirmAnswer>((resolve) => {
            answer = (decision) => resolve({ decision });
          });
        },
      });
      const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      h.setScheduled({ version: '1.3.0', at, resume: true });
      let wake = (): void => undefined;
      h.updater.startCheckLoop({
        on: (event, listener) => {
          if (event === 'resume') wake = listener;
        },
      });
      await h.updater.runUpdateCheck();
      await vi.waitFor(() =>
        expect(h.updater.status().phase.state).toBe('ready-to-install'),
      );
      expect(h.asked).toEqual([]); // held by its schedule
      // The install modal is up (an update step in flight) when the
      // machine wakes long after the scheduled time.
      void h.updater.applyUpdate();
      await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
      vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
      wake();
      expect(h.calls).not.toContain('spawnSwap');
      expect(h.asked).toEqual(['1.3.0']);
      // «Ahora no» to that same install: no second prompt, no install.
      answer('cancel');
      await vi.advanceTimersByTimeAsync(61 * 1000);
      expect(h.asked).toEqual(['1.3.0']);
      expect(h.calls).not.toContain('spawnSwap');
      expect(h.scheduled()).toBeNull();
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });

  it('recovers a scheduled install at launch with automatic updates off', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({ autoUpdate: () => false });
    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.setScheduled({ version: '1.3.0', at, resume: true });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() =>
      expect(h.updater.status().phase.state).toBe('ready-to-install'),
    );
    expect(h.updater.staged()?.version).toBe('1.3.0');
    expect(h.asked).toEqual([]); // held by its schedule, armed again
    expect(h.scheduled()).toEqual({ version: '1.3.0', at, resume: true });
    h.updater.cancelScheduledInstall();
    log.mockRestore();
  });

  it('leaves a newer release alone with automatic updates off, dropping the old schedule', async () => {
    const h = harness({ autoUpdate: () => false });
    h.setScheduled({
      version: '1.2.5',
      at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      resume: true,
    });
    await h.updater.runUpdateCheck();
    expect(h.calls).not.toContain('download');
    expect(h.updater.available()).toBeNull();
    expect(h.scheduled()).toBeNull();
    expect(h.banners).toEqual([]);
  });

  it('checks nothing with automatic updates off and nothing scheduled', async () => {
    let checks = 0;
    const h = harness({
      autoUpdate: () => false,
      checkForUpdate: () => {
        checks += 1;
        return Promise.resolve(update);
      },
    });
    await h.updater.runUpdateCheck();
    expect(checks).toBe(0);
  });

  it('asks about a newer version, dropping the schedule of the older one', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    h.setScheduled({
      version: '1.2.5',
      at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      resume: true,
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    expect(h.scheduled()).toBeNull();
    log.mockRestore();
  });

  it('tells the shutdown not to bring anything back when the box was unchecked', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return Promise.resolve({ decision: 'confirm', resume: false });
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.calls).toContain('quit:200'));
    expect(h.calls).toContain('markUpdateExit:no-resume');
    log.mockRestore();
  });

  it('brings everything back after a headless install', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.canInstallStaged()).toBe(true));
    await h.updater.installStagedHeadless();
    expect(h.calls).toContain('markUpdateExit');
    log.mockRestore();
  });

  it('keeps a scheduled resume choice for a headless install, and forgets the schedule', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    h.setScheduled({ version: '1.3.0', at, resume: false });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.canInstallStaged()).toBe(true));
    // A phone's «Instalar» (or «Instalar ahora»): no modal, no resume given.
    await h.updater.installStagedHeadless();
    expect(h.calls).toContain('markUpdateExit:no-resume');
    expect(h.scheduled()).toBeNull();
    log.mockRestore();
  });

  it('answers busy to a second headless install instead of swapping twice', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.canInstallStaged()).toBe(true));
    const first = h.updater.installStagedHeadless();
    const second = h.updater.installStagedHeadless();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(second).resolves.toEqual({ ok: false, busy: true });
    expect(h.calls.filter((c) => c === 'spawnSwap')).toHaveLength(1);
    log.mockRestore();
  });

  it('drops the schedule of a version whose copy fails its check, keeping the failure banner', async () => {
    const h = harness({ verifySha256: () => Promise.resolve(false) });
    h.setScheduled({
      version: '1.3.0',
      at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      resume: true,
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.banners).toHaveLength(1));
    expect(h.scheduled()).toBeNull();
  });

  it('keeps the schedule through failed downloads, retrying after a growing wait and announcing the first only', async () => {
    let downloads = 0;
    const h = harness({
      downloadFile: (_url, dest) => {
        downloads += 1;
        return downloads <= 2
          ? Promise.reject(new Error('ECONNRESET'))
          : Promise.resolve(dest);
      },
    });
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const at = new Date(clock + 24 * 60 * 60 * 1000).toISOString();
    h.setScheduled({ version: '1.3.0', at, resume: true });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.banners).toHaveLength(1));
    expect(h.scheduled()).toMatchObject({ version: '1.3.0', at });
    // The next check, a minute later, waits.
    clock += 60_000;
    await h.updater.runUpdateCheck();
    expect(downloads).toBe(1);
    // Five minutes after the failure it tries again, and fails quietly.
    clock += 4 * 60_000;
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(downloads).toBe(2));
    // The next wait is longer: fifteen minutes.
    clock += 10 * 60_000;
    await h.updater.runUpdateCheck();
    expect(downloads).toBe(2);
    clock += 5 * 60_000;
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.canInstallStaged()).toBe(true));
    expect(downloads).toBe(3);
    expect(
      h.banners.filter((b) => b.includes('No se pudo preparar')),
    ).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('forgets a schedule once the install modal installs that update', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    h.setScheduled({
      version: '1.3.0',
      at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      resume: true,
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.canInstallStaged()).toBe(true));
    h.confirm.answer = 'confirm';
    await h.updater.applyUpdate();
    expect(h.calls).toContain('spawnSwap');
    expect(h.scheduled()).toBeNull();
    log.mockRestore();
  });

  it('opens no second modal while one is still waiting', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toHaveLength(1));
    await expect(h.updater.applyUpdate()).resolves.toEqual({
      ok: false,
      busy: true,
    });
    expect(h.asked).toHaveLength(1);
    log.mockRestore();
  });

  it('starts a single swap when the phone installs while the modal waits', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let answer: (decision: 'confirm' | 'cancel') => void = () => undefined;
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>((resolve) => {
          answer = (decision) =>
            resolve(
              decision === 'confirm'
                ? { decision, resume: true }
                : { decision },
            );
        });
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toHaveLength(1));
    await expect(h.updater.installStagedHeadless()).resolves.toMatchObject({
      ok: true,
      quitting: true,
    });
    answer('confirm');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.calls.filter((call) => call === 'spawnSwap')).toHaveLength(1);
    log.mockRestore();
  });

  it('keeps the download the open modal asks about when a newer release turns up', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let answer: (decision: 'confirm' | 'cancel') => void = () => undefined;
    let latest = update;
    const h = harness({
      checkForUpdate: () => Promise.resolve(latest),
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>((resolve) => {
          answer = (decision) =>
            resolve(
              decision === 'confirm'
                ? { decision, resume: true }
                : { decision },
            );
        });
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.calls).not.toContain(`stage:${path.join(updatesDir, '1.4.0')}`);
    expect(h.dirs.get(updatesDir)).toContain('1.3.0');
    expect(h.updater.staged()?.version).toBe('1.3.0');
    answer('confirm');
    await vi.waitFor(() => expect(h.calls).toContain('spawnSwap'));
    log.mockRestore();
  });

  it('refuses a simulated staging while the modal waits, keeping its copy', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    await expect(
      h.updater.stageFromZip('/tmp/DevBar.zip', {
        ...update,
        version: '1.4.0',
      }),
    ).rejects.toThrow(/aviso de instalación/);
    expect(h.calls).not.toContain('extract:/tmp/DevBar.zip');
    expect(h.updater.staged()?.version).toBe('1.3.0');
    log.mockRestore();
  });

  it('keeps the release the modal asks about when a simulation tries to replace it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness({
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    expect(() =>
      h.updater.setSimulatedUpdate({ ...update, version: '1.4.0' }),
    ).toThrow(/aviso de instalación/);
    expect(() => h.updater.setSimulatedUpdate(null)).toThrow(
      /aviso de instalación/,
    );
    expect(h.updater.available()?.version).toBe('1.3.0');
    expect(h.updater.canInstallStaged(), 'a phone can still install').toBe(
      true,
    );
    log.mockRestore();
  });

  it('lets the phone install what the modal asks about after a newer release turns up', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let latest = update;
    const h = harness({
      checkForUpdate: () => Promise.resolve(latest),
      confirmInstall: (version) => {
        h.asked.push(version);
        return new Promise<ConfirmAnswer>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    expect(h.updater.available()?.version).toBe('1.3.0');
    expect(h.updater.status().phase).toMatchObject({
      state: 'ready-to-install',
      version: '1.3.0',
    });
    expect(h.updater.canInstallStaged()).toBe(true);
    await expect(h.updater.installStagedHeadless()).resolves.toMatchObject({
      ok: true,
      quitting: true,
    });
    log.mockRestore();
  });

  it('leaves the release as it was when the simulated copy fails to unpack', async () => {
    const h = harness({
      extractUpdate: () => Promise.reject(new Error('bad zip')),
    });
    await expect(
      h.updater.stageFromZip('/tmp/DevBar.zip', {
        ...update,
        version: '1.4.0',
      }),
    ).rejects.toThrow('bad zip');
    expect(h.updater.available()).toBeNull();
    expect(h.updater.staged()).toBeNull();
  });

  it('keeps a real download out while a simulated copy unpacks', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let unpack: () => void = () => undefined;
    const h = harness({
      extractUpdate: (input) =>
        new Promise((resolve) => {
          unpack = () =>
            resolve({ version: input.version, appPath: '/staged-sim' });
        }),
    });
    const staging = h.updater.stageFromZip('/tmp/DevBar.zip', {
      ...update,
      version: '1.4.0',
    });
    await h.updater.runUpdateCheck();
    expect(h.calls, 'no real download while it unpacks').not.toContain(
      'download',
    );
    unpack();
    await staging;
    expect(h.updater.staged()?.version).toBe('1.4.0');
    expect(h.updater.available()?.version).toBe('1.4.0');
    log.mockRestore();
  });

  it('refuses a simulated staging while a real download runs', async () => {
    const h = harness({
      downloadFile: () => new Promise<string>(() => undefined),
    });
    await h.updater.runUpdateCheck();
    await expect(
      h.updater.stageFromZip('/tmp/DevBar.zip', update),
    ).rejects.toThrow(/descarga en curso/);
    expect(h.updater.available(), 'nothing published').toEqual(update);
    expect(h.calls).not.toContain('extract:/tmp/DevBar.zip');
    expect(h.asked).toEqual([]);
  });

  it('ends on the newer release, and stages it, when one turned up mid-download', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let latest = update;
    let finish: () => void = () => undefined;
    const h = harness({
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: (_url, dest) => {
        h.calls.push('download');
        return new Promise<string>((resolve) => {
          finish = () => resolve(dest);
        });
      },
    });
    await h.updater.runUpdateCheck();
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    finish();
    await vi.waitFor(() =>
      expect(h.calls.filter((call) => call === 'download')).toHaveLength(2),
    );
    expect(h.notices, 'no ready notice for the superseded copy').toEqual([]);
    expect(h.asked).toEqual([]);
    log.mockRestore();
  });

  it('still stages the newer release a manual check asked for when the first download fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    let latest = update;
    let failFirst: (reason: Error) => void = () => undefined;
    const h = harness({
      autoUpdate: () => false,
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: () => {
        h.calls.push('download');
        return h.calls.filter((call) => call === 'download').length === 1
          ? new Promise<string>((_resolve, reject) => {
              failFirst = reject;
            })
          : new Promise<string>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck({ manual: true });
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck({ manual: true });
    failFirst(new Error('network down'));
    await vi.waitFor(() =>
      expect(h.calls.filter((call) => call === 'download')).toHaveLength(2),
    );
    warn.mockRestore();
    error.mockRestore();
  });

  it('keeps a manual request when a later automatic check finds the same release', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let auto = true;
    let latest = update;
    let finish: () => void = () => undefined;
    const h = harness({
      autoUpdate: () => auto,
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: (_url, dest) => {
        h.calls.push('download');
        return new Promise<string>((resolve) => {
          finish = () => resolve(dest);
        });
      },
    });
    await h.updater.runUpdateCheck();
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck({ manual: true });
    await h.updater.runUpdateCheck();
    auto = false;
    finish();
    await vi.waitFor(() =>
      expect(h.calls.filter((call) => call === 'download')).toHaveLength(2),
    );
    log.mockRestore();
  });

  it('downloads no newer release an automatic check found once the switch is off', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let auto = true;
    let latest = update;
    let finish: () => void = () => undefined;
    const h = harness({
      autoUpdate: () => auto,
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: (_url, dest) => {
        h.calls.push('download');
        return new Promise<string>((resolve) => {
          finish = () => resolve(dest);
        });
      },
    });
    await h.updater.runUpdateCheck();
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    auto = false;
    finish();
    await vi.waitFor(() => expect(h.updater.staged()?.version).toBe('1.3.0'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.calls.filter((call) => call === 'download')).toHaveLength(1);
    log.mockRestore();
  });

  it('starts no new download once the swap has started', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let latest = update;
    const h = harness({ checkForUpdate: () => Promise.resolve(latest) });
    h.confirm.answer = 'confirm';
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.calls).toContain('quit:200'));
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.calls).not.toContain(`stage:${path.join(updatesDir, '1.4.0')}`);
    expect(h.dirs.get(updatesDir)).toContain('1.3.0');
    log.mockRestore();
  });

  it('starts no second download while one runs', async () => {
    let latest = update;
    const h = harness({
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: () => {
        h.calls.push('download');
        return new Promise<string>(() => undefined);
      },
    });
    await h.updater.runUpdateCheck();
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    expect(h.calls.filter((call) => call === 'download')).toHaveLength(1);
  });

  it('asks only about the release it staged, never one found meanwhile', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let latest = update;
    let finish: () => void = () => undefined;
    const messageBox = vi.fn(() => Promise.resolve({ response: 0 }));
    const h = harness({
      messageBox,
      checkForUpdate: () => Promise.resolve(latest),
      downloadFile: (_url, dest) =>
        new Promise<string>((resolve) => {
          finish = () => resolve(dest);
        }),
    });
    await h.updater.runUpdateCheck();
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    finish();
    await vi.waitFor(() => expect(h.updater.staged()?.version).toBe('1.3.0'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.asked).toEqual([]);
    expect(messageBox, 'no assisted download for 1.4.0').not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('keeps the version being downloaded out of a prune', async () => {
    const h = harness({
      downloadFile: () => new Promise<string>(() => undefined),
    });
    await h.updater.runUpdateCheck();
    h.dirs.set(updatesDir, ['1.2.0', '1.3.0', 'file.zip']);
    h.updater.pruneStagedUpdates('1.2.0');
    expect(h.removed).not.toContain(path.join(updatesDir, '1.3.0'));
  });

  it('frees the download slot even when the download cannot be removed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let latest = update;
    const h = harness({
      checkForUpdate: () => Promise.resolve(latest),
      updaterFs: {
        mkdirSync: () => undefined,
        rmSync: (target) => {
          if (target.endsWith('.zip')) throw new Error('EPERM');
        },
        readdirSync: () => [],
        isDirectory: () => true,
        readInstalledPlist: () => null,
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    await new Promise((resolve) => setTimeout(resolve, 0));
    latest = { ...update, version: '1.4.0' };
    await h.updater.runUpdateCheck();
    await vi.waitFor(() =>
      expect(h.calls).toContain(`stage:${path.join(updatesDir, '1.4.0')}`),
    );
    log.mockRestore();
  });

  it('asks nothing when the install folder can no longer take the copy', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const messageBox = vi.fn(() => Promise.resolve({ response: 0 }));
    const h = harness({
      messageBox,
      canInstallInPlace: (installed): installed is string => {
        void installed;
        return false;
      },
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.updater.staged()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.asked).toEqual([]);
    expect(messageBox, 'no unrequested assisted dialog').not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('opens no install prompt, nor a phone install, while a simulated copy unpacks', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let unpack: () => void = () => undefined;
    const h = harness({
      extractUpdate: (input) =>
        new Promise((resolve) => {
          unpack = () =>
            resolve({ version: input.version, appPath: '/staged-sim' });
        }),
    });
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const staging = h.updater.stageFromZip('/tmp/DevBar.zip', {
      ...update,
      version: '1.4.0',
    });
    await expect(h.updater.applyUpdate()).resolves.toEqual({
      ok: false,
      busy: true,
    });
    expect(h.updater.canInstallStaged()).toBe(false);
    expect(() => h.updater.setSimulatedUpdate(null)).toThrow(
      /descarga en curso/,
    );
    unpack();
    await staging;
    log.mockRestore();
  });

  it('refuses to simulate again the version already staged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const h = harness();
    await h.updater.runUpdateCheck();
    await vi.waitFor(() => expect(h.asked).toEqual(['1.3.0']));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(
      h.updater.stageFromZip('/tmp/DevBar.zip', update),
    ).rejects.toThrow(/ya está preparada/);
    expect(h.calls).not.toContain('extract:/tmp/DevBar.zip');
    log.mockRestore();
  });
});
