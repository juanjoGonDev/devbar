import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeCommandId } from '../src/compound-id.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { GlobalSettings, Group } from '../src/domain-types.js';
import { ProcessManager } from '../src/process-manager.js';

async function waitUntil(predicate: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.skipIf(process.platform === 'win32')(
  'src/process-manager.ts — commands that end but keep running outside',
  () => {
    let dir: string;
    let previousShell: string | undefined;
    let previousHome: string | undefined;
    let pm: ProcessManager | null = null;

    function manager(
      lifecycle: Record<string, unknown>,
      command = 'touch up.flag',
    ): ProcessManager {
      const group: Group = normalizeGroup({
        id: 'g1',
        name: 'Docker',
        path: dir,
        commands: [{ id: 'c1', name: 'Up', command, lifecycle }],
      });
      pm = new ProcessManager({
        getGroup: (id) => (id === group.id ? group : null),
        listGroups: () => [group],
        getGlobalSettings: () =>
          ({ interactiveTerminal: false }) as GlobalSettings,
      });
      return pm;
    }

    beforeAll(() => {
      previousShell = process.env.SHELL;
      previousHome = process.env.HOME;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-external-'));
      process.env.SHELL = '/bin/bash';
      process.env.HOME = dir;
    });
    afterAll(() => {
      if (previousShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = previousShell;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    afterEach(() => {
      pm?.shutdown();
      pm = null;
      fs.rmSync(path.join(dir, 'up.flag'), { force: true });
      fs.rmSync(path.join(dir, 'down.flag'), { force: true });
    });

    const id = makeCommandId('g1', 'c1');

    it('stays running after the launcher exits and stops with its stop command', async () => {
      const services = manager({
        persistent: false,
        check: 'test -f up.flag && echo up',
        checkNeedsOutput: true,
        stop: 'rm up.flag',
      });
      expect(services.start(id).ok).toBe(true);
      await waitUntil(
        () =>
          services.getState(id).child === null && services.external.isUp(id),
      );
      expect(services.getState(id).status).toBe('running');
      expect(services.runningCommandIds()).toEqual([id]);

      const result = await services.stop(id);

      expect(result).toEqual({ ok: true });
      expect(services.getState(id).status).toBe('stopped');
      expect(fs.existsSync(path.join(dir, 'up.flag'))).toBe(false);
    });

    it('ends stopped when the check finds nothing after the launcher exits', async () => {
      const services = manager({ persistent: false, check: 'test -f nope' });
      services.start(id);
      await waitUntil(() => services.getState(id).status === 'stopped');
      expect(services.getState(id).lastError).toMatch(/comprobación/);
    });

    it('adopts at boot a launcher that is already up, and quitting leaves it up', async () => {
      fs.writeFileSync(path.join(dir, 'up.flag'), '');
      const services = manager({
        persistent: false,
        check: 'test -f up.flag',
        stop: 'rm up.flag',
      });

      await services.detectExternal();
      expect(services.getState(id).status).toBe('running');

      await services.stopAll();
      expect(fs.existsSync(path.join(dir, 'up.flag'))).toBe(true);
    });

    it('runs the stop command of a persistent command after ending its process', async () => {
      const services = manager(
        { persistent: true, stop: 'touch down.flag' },
        'sleep 30',
      );
      services.start(id);
      await waitUntil(() => services.getState(id).child?.pid != null);
      await new Promise((resolve) => setTimeout(resolve, 200));

      const result = await services.stop(id);

      expect(result).toEqual({ ok: true });
      expect(services.getState(id).status).toBe('stopped');
      expect(fs.existsSync(path.join(dir, 'down.flag'))).toBe(true);
    });

    it('runs the stop command of a launcher stopped before it finished', async () => {
      const services = manager(
        {
          persistent: false,
          check: 'test -f up.flag',
          stop: 'touch down.flag',
        },
        'sleep 30',
      );
      services.start(id);
      await waitUntil(() => services.getState(id).child?.pid != null);
      await new Promise((resolve) => setTimeout(resolve, 200));

      await services.stop(id);

      expect(services.getState(id).status).toBe('stopped');
      expect(fs.existsSync(path.join(dir, 'down.flag'))).toBe(true);
    });

    it('keeps a persistent command stopped, with the error, when its stop command fails', async () => {
      const services = manager(
        { persistent: true, stop: 'exit 3' },
        'sleep 30',
      );
      services.start(id);
      await waitUntil(() => services.getState(id).child?.pid != null);
      await new Promise((resolve) => setTimeout(resolve, 200));

      const result = await services.stop(id);

      expect(result.ok).toBe(false);
      expect(services.getState(id).status).toBe('stopped');
      expect(services.getState(id).lastError).toMatch(/salida 3/);
    });

    it('does not run stop commands when DevBar quits', async () => {
      const services = manager(
        { persistent: true, stop: 'touch down.flag' },
        'sleep 30',
      );
      services.start(id);
      await waitUntil(() => services.getState(id).child?.pid != null);
      await new Promise((resolve) => setTimeout(resolve, 200));

      await services.stopAll();

      expect(fs.existsSync(path.join(dir, 'down.flag'))).toBe(false);
    });

    it('runs no stop command for a command that was not running', async () => {
      const services = manager({ persistent: true, stop: 'touch down.flag' });
      await services.stop(id);
      expect(fs.existsSync(path.join(dir, 'down.flag'))).toBe(false);
    });

    it('still treats a persistent command that exits as stopped', async () => {
      const services = manager({ persistent: true, check: 'true' });
      services.start(id);
      await waitUntil(() => services.getState(id).status === 'stopped');
      expect(services.external.isUp(id)).toBe(false);
    });
  },
);
