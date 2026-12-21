import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CommandLifecycle,
  LogEntry,
  ProcessStatus,
} from '../src/domain-types.js';
import {
  ExternalLifecycle,
  type ExternalHost,
} from '../src/process/external-lifecycle.js';
import type {
  ShellLineOptions,
  ShellLineResult,
} from '../src/process/shell-line.js';

const DOCKER: CommandLifecycle = {
  persistent: false,
  check: 'docker compose ps -q',
  checkNeedsOutput: true,
  stop: 'docker compose down',
};

function ok(output = 'abc'): ShellLineResult {
  return { code: 0, output, timedOut: false, error: null };
}

function failed(code = 1): ShellLineResult {
  return { code, output: '', timedOut: false, error: null };
}

function setup(
  lifecycle: CommandLifecycle | null = DOCKER,
  answers: Record<string, ShellLineResult[]> = {},
  delays: Record<string, number> = {},
) {
  const status = new Map<string, ProcessStatus>();
  const errors = new Map<string, string | null>();
  const logs: LogEntry[] = [];
  const calls: string[] = [];
  let child = false;
  let current = lifecycle;
  let asks = true;
  let cwd = '/tmp';
  const host: ExternalHost = {
    target: () => (current ? { lifecycle: current, cwd, env: {}, asks } : null),
    status: (id) => status.get(id) ?? 'stopped',
    hasChild: () => child,
    update: (id, patch) => {
      status.set(id, patch.status);
      if (patch.lastError !== undefined) errors.set(id, patch.lastError);
    },
    log: (_id, entry) => logs.push(entry),
  };
  const run = vi.fn(
    (line: string, options: ShellLineOptions): Promise<ShellLineResult> => {
      calls.push(line);
      if (line === DOCKER.stop)
        options.onLine?.('Container db Stopped', 'stderr');
      const answer = answers[line]?.shift() ?? ok();
      const delay = delays[line] ?? 0;
      if (delay === 0) return Promise.resolve(answer);
      return new Promise((resolve) => setTimeout(() => resolve(answer), delay));
    },
  );
  const external = new ExternalLifecycle(host, {
    run,
    pollMs: 1000,
    launchGraceMs: 0,
    launchRetryMs: 10,
  });
  return {
    external,
    status,
    errors,
    logs,
    calls,
    setChild: (value: boolean) => (child = value),
    setLifecycle: (value: CommandLifecycle | null) => (current = value),
    setAsks: (value: boolean) => (asks = value),
    setCwd: (value: string) => (cwd = value),
    lines: () => logs.map((entry) => entry.line),
  };
}

describe('src/process/external-lifecycle.ts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a launcher running when its check passes after it ends', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');

    await t.external.launched('cmd:g:c');

    expect(t.external.isUp('cmd:g:c')).toBe(true);
    expect(t.status.get('cmd:g:c')).toBe('running');
    expect(t.lines()).toContain('● Sigue en marcha fuera de DevBar');
    t.external.shutdown();
  });

  it('stops a launcher whose check fails, saying why', async () => {
    const t = setup(DOCKER, { [DOCKER.check ?? '']: [failed()] });
    t.status.set('cmd:g:c', 'running');

    await t.external.launched('cmd:g:c');

    expect(t.external.isUp('cmd:g:c')).toBe(false);
    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.errors.get('cmd:g:c')).toMatch(/comprobación/);
  });

  it('waits for a launcher whose service takes a while to come up', async () => {
    const t = setup(DOCKER, {
      [DOCKER.check ?? '']: [failed(), failed(), ok()],
    });
    Object.assign(t.external, { launchGraceMs: 5000 });
    t.status.set('cmd:g:c', 'running');

    await t.external.launched('cmd:g:c');

    expect(t.external.isUp('cmd:g:c')).toBe(true);
    expect(t.calls).toHaveLength(3);
    t.external.shutdown();
  });

  it('keeps watching a service whose stop command failed', async () => {
    vi.useFakeTimers();
    const t = setup(
      DOCKER,
      {
        [DOCKER.check ?? '']: [ok(), failed()],
        [DOCKER.stop ?? '']: [failed(2)],
      },
      { [DOCKER.stop ?? '']: 2500 },
    );
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    const stopping = t.external.stop('cmd:g:c');

    await vi.advanceTimersByTimeAsync(2500);
    expect((await stopping).ok).toBe(false);
    expect(t.status.get('cmd:g:c')).toBe('running');
    await vi.advanceTimersByTimeAsync(1000);

    expect(t.status.get('cmd:g:c')).toBe('stopped');
  });

  it('lets only the newest launch of a service decide whether it is up', async () => {
    vi.useFakeTimers();
    const t = setup(
      DOCKER,
      { [DOCKER.check ?? '']: [failed(), ok()] },
      { [DOCKER.check ?? '']: 100 },
    );
    t.status.set('cmd:g:c', 'running');
    const first = t.external.launched('cmd:g:c');
    const second = t.external.launched('cmd:g:c');

    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([first, second]);

    expect(t.status.get('cmd:g:c')).toBe('running');
    expect(t.external.isUp('cmd:g:c')).toBe(true);
    t.external.shutdown();
  });

  it('keeps a service up when its check does not answer in time', async () => {
    vi.useFakeTimers();
    const slow = { code: null, output: '', timedOut: true, error: null };
    const t = setup(DOCKER, { [DOCKER.check ?? '']: [ok(), slow] });
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    await vi.advanceTimersByTimeAsync(1000);

    expect(t.status.get('cmd:g:c')).toBe('running');
    expect(t.external.isUp('cmd:g:c')).toBe(true);
    t.external.shutdown();
  });

  it('lets go of a tracked service whose command no longer ends on its own', async () => {
    const lifecycle = { ...DOCKER };
    const t = setup(lifecycle);
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    lifecycle.persistent = true;
    t.external.reconcile();

    expect(t.external.isUp('cmd:g:c')).toBe(false);
    expect(t.status.get('cmd:g:c')).toBe('stopped');
  });

  it('lets go of a launch still coming up once its command no longer ends on its own', async () => {
    vi.useFakeTimers();
    const lifecycle = { ...DOCKER };
    const t = setup(lifecycle, { [DOCKER.check ?? '']: [failed(), ok()] });
    Object.assign(t.external, { launchGraceMs: 5000, launchRetryMs: 100 });
    t.status.set('cmd:g:c', 'running');
    const launching = t.external.launched('cmd:g:c');
    await vi.advanceTimersByTimeAsync(0);

    lifecycle.persistent = true;
    t.external.reconcile();
    await vi.advanceTimersByTimeAsync(200);
    await launching;

    expect(t.external.isTracked('cmd:g:c')).toBe(false);
    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.lines().at(-1)).toMatch(/puede seguir en marcha/);
  });

  it('lets a stop under way decide a command saved as persistent meanwhile', async () => {
    vi.useFakeTimers();
    const lifecycle = { ...DOCKER };
    const t = setup(
      lifecycle,
      { [DOCKER.stop ?? '']: [failed(2)] },
      { [DOCKER.stop ?? '']: 500 },
    );
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    const stopping = t.external.stop('cmd:g:c');

    lifecycle.persistent = true;
    t.external.reconcile();
    expect(t.status.get('cmd:g:c')).toBe('stopping');
    await vi.advanceTimersByTimeAsync(500);
    await stopping;

    expect(t.external.isTracked('cmd:g:c')).toBe(false);
    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.errors.get('cmd:g:c')).toMatch(/parada ha fallado/);
  });

  it('asks before running the stop command, and keeps the service when declined', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    const asked: string[] = [];
    t.external.confirmStop = (_id, line) => {
      asked.push(line);
      return Promise.resolve(false);
    };

    const result = await t.external.stop('cmd:g:c');

    expect(asked).toEqual([DOCKER.stop]);
    expect(result).toEqual({
      ok: false,
      error: 'Parada cancelada: no se ha ejecutado su comando',
      cancelled: true,
    });
    expect(t.calls).not.toContain(DOCKER.stop);
    expect(t.status.get('cmd:g:c')).toBe('running');
    expect(t.external.isUp('cmd:g:c')).toBe(true);
    t.external.shutdown();
  });

  it('reports a declined stop command as a refused stop without an error once its process has ended', async () => {
    const t = setup({ ...DOCKER, persistent: true });
    t.status.set('cmd:g:c', 'stopped');
    t.external.confirmStop = () => Promise.resolve(false);

    const result = await t.external.after(
      'cmd:g:c',
      true,
      Promise.resolve({ ok: true }),
    );

    expect(result.ok).toBe(false);
    expect(t.calls).not.toContain(DOCKER.stop);
    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.errors.get('cmd:g:c')).toBeNull();
    expect(t.lines().at(-1)).toBe(
      '■ Detenido; no se ha ejecutado su comando de parada',
    );
  });

  it('runs no stop command whose folder changed while it was being confirmed', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    t.external.confirmStop = () => {
      t.setCwd('/srv/other');
      return Promise.resolve(true);
    };

    expect(await t.external.stop('cmd:g:c')).toMatchObject({ ok: false });
    expect(t.calls).not.toContain(DOCKER.stop);
    t.external.shutdown();
  });

  it('hands the stop origin to its question', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    const origins: unknown[] = [];
    t.external.confirmStop = (_id, _line, _signal, origin) => {
      origins.push(origin);
      return Promise.resolve(true);
    };

    await t.external.stop('cmd:g:c', 'running', undefined, {
      via: 'schedule',
    });

    expect(origins).toEqual([{ via: 'schedule' }]);
    t.external.shutdown();
  });

  it('still runs the stop command of a command that never asks while DevBar is quitting', async () => {
    const t = setup({ ...DOCKER, persistent: true });
    t.setAsks(false);
    const confirmStop = vi.fn(() => Promise.resolve(false));
    t.external.confirmStop = confirmStop;
    t.status.set('cmd:g:c', 'running');
    t.external.shutdown();

    const result = await t.external.after(
      'cmd:g:c',
      true,
      Promise.resolve({ ok: true }),
    );

    expect(result).toEqual({ ok: true });
    expect(confirmStop).not.toHaveBeenCalled();
    expect(t.calls).toContain(DOCKER.stop);
  });

  it('still runs the stop command of a command that never asks when the caller has given up', async () => {
    const t = setup({ ...DOCKER, persistent: true });
    t.status.set('cmd:g:c', 'running');
    t.external.confirmStop = () => Promise.resolve(true);
    const controller = new AbortController();
    controller.abort();

    await t.external.after(
      'cmd:g:c',
      true,
      Promise.resolve({ ok: true }),
      controller.signal,
    );
    await t.external.settling();

    expect(t.calls).toContain(DOCKER.stop);
  });

  it('runs no stop command that changed or was removed while it was being confirmed', async () => {
    for (const next of [{ ...DOCKER, stop: 'docker compose down -v' }, null]) {
      const t = setup();
      t.status.set('cmd:g:c', 'running');
      await t.external.launched('cmd:g:c');
      t.external.confirmStop = () => {
        t.setLifecycle(next);
        return Promise.resolve(true);
      };

      const result = await t.external.stop('cmd:g:c');

      expect(result).toMatchObject({ ok: false });
      expect(
        t.calls.some((line) => line.startsWith('docker compose down')),
      ).toBe(false);
      expect(t.lines().join('\n')).toMatch(
        /ha cambiado mientras se confirmaba/,
      );
      t.external.shutdown();
    }
  });

  it('keeps a service running while its stop waits for an answer, and lets quitting go on', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    let answer: (value: boolean) => void = () => undefined;
    t.external.confirmStop = () =>
      new Promise<boolean>((resolve) => (answer = resolve));

    const stopping = t.external.stop('cmd:g:c');
    await Promise.resolve();
    expect(t.status.get('cmd:g:c')).toBe('running');
    await t.external.settling();
    t.external.shutdown();
    answer(true);

    expect((await stopping).ok).toBe(false);
    expect(t.calls).not.toContain(DOCKER.stop);
  });

  it('asks nothing once DevBar is quitting, and passes the caller signal on', async () => {
    const t = setup({ ...DOCKER, persistent: true });
    const signals: (AbortSignal | undefined)[] = [];
    t.external.confirmStop = (_id, _line, signal) => {
      signals.push(signal);
      return Promise.resolve(true);
    };
    const controller = new AbortController();
    t.status.set('cmd:g:c', 'running');
    await t.external.after(
      'cmd:g:c',
      true,
      Promise.resolve({ ok: true }),
      controller.signal,
    );
    expect(signals[0]).toBeInstanceOf(AbortSignal);

    t.external.shutdown();
    await t.external.after('cmd:g:c', true, Promise.resolve({ ok: true }));

    expect(signals).toHaveLength(1);
  });

  it('keeps asking while a caller without a signal still waits, and lets each caller leave', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    let asked: AbortSignal | undefined;
    let answer: (value: boolean) => void = () => undefined;
    t.external.confirmStop = (_id, _line, signal) => {
      asked = signal;
      return new Promise<boolean>((resolve) => (answer = resolve));
    };
    const workflow = new AbortController();

    const mine = t.external.stop('cmd:g:c');
    const theirs = t.external.stop('cmd:g:c', 'running', workflow.signal);
    workflow.abort();

    expect(await theirs).toMatchObject({ ok: false });
    expect(asked?.aborted).toBe(false);
    answer(true);
    expect(await mine).toEqual({ ok: true });
  });

  it('closes the question once every caller waiting on it has given up', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    let asked: AbortSignal | undefined;
    t.external.confirmStop = (_id, _line, signal) => {
      asked = signal;
      return new Promise<boolean>((resolve) =>
        signal?.addEventListener('abort', () => resolve(false)),
      );
    };
    const first = new AbortController();
    const second = new AbortController();

    const one = t.external.stop('cmd:g:c', 'running', first.signal);
    const two = t.external.stop('cmd:g:c', 'running', second.signal);
    first.abort();
    await Promise.resolve();
    expect(asked?.aborted).toBe(false);
    second.abort();

    await Promise.all([one, two]);
    expect(asked?.aborted).toBe(true);
    expect(t.status.get('cmd:g:c')).toBe('running');
    t.external.shutdown();
  });

  it('runs the stop command once it is confirmed', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    t.external.confirmStop = () => Promise.resolve(true);

    expect(await t.external.stop('cmd:g:c')).toEqual({ ok: true });
    expect(t.calls).toContain(DOCKER.stop);
  });

  it('counts a check that prints nothing as down when it must print something', async () => {
    const t = setup(DOCKER, { [DOCKER.check ?? '']: [ok('  \n')] });
    t.status.set('cmd:g:c', 'running');

    await t.external.launched('cmd:g:c');

    expect(t.status.get('cmd:g:c')).toBe('stopped');
  });

  it('assumes a launcher without a check is still up', async () => {
    const t = setup({ ...DOCKER, check: null, checkNeedsOutput: false });
    t.status.set('cmd:g:c', 'running');

    await t.external.launched('cmd:g:c');

    expect(t.external.isUp('cmd:g:c')).toBe(true);
    expect(t.calls).toEqual([]);
  });

  it('does not take over a run the user stopped or restarted meanwhile', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'stopped');
    await t.external.launched('cmd:g:c');
    expect(t.external.isUp('cmd:g:c')).toBe(false);

    t.status.set('cmd:g:c', 'running');
    t.setChild(true);
    await t.external.launched('cmd:g:c');
    expect(t.external.isUp('cmd:g:c')).toBe(false);
  });

  it('runs the stop command, streams its output and ends stopped', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    const result = await t.external.stop('cmd:g:c');

    expect(result).toEqual({ ok: true });
    expect(t.calls).toContain('docker compose down');
    expect(t.lines()).toContain('Container db Stopped');
    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.external.isUp('cmd:g:c')).toBe(false);
  });

  it('stays running with the error when the stop command fails', async () => {
    const t = setup(DOCKER, { [DOCKER.stop ?? '']: [failed(2)] });
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    const result = await t.external.stop('cmd:g:c');

    expect(result.ok).toBe(false);
    expect(result.error).toBe('El comando de parada ha fallado (salida 2)');
    expect(t.status.get('cmd:g:c')).toBe('running');
    expect(t.external.isUp('cmd:g:c')).toBe(true);
    t.external.shutdown();
  });

  it('runs one stop command for two clicks', async () => {
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    await Promise.all([t.external.stop('cmd:g:c'), t.external.stop('cmd:g:c')]);

    expect(t.calls.filter((line) => line === DOCKER.stop)).toHaveLength(1);
  });

  it('lets go of a launcher with no stop command and warns that it keeps running', async () => {
    const t = setup({ ...DOCKER, stop: null });
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    await t.external.stop('cmd:g:c');

    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.lines().at(-1)).toMatch(/sigue en marcha/);
  });

  it('notices when the service goes down on its own', async () => {
    vi.useFakeTimers();
    const t = setup(DOCKER, { [DOCKER.check ?? '']: [ok(), ok(), failed()] });
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');

    await vi.advanceTimersByTimeAsync(1000);
    expect(t.status.get('cmd:g:c')).toBe('running');
    await vi.advanceTimersByTimeAsync(1000);

    expect(t.status.get('cmd:g:c')).toBe('stopped');
    expect(t.external.isUp('cmd:g:c')).toBe(false);
  });

  it('adopts at boot what is already up outside DevBar, and nothing else', async () => {
    const t = setup(DOCKER, { [DOCKER.check ?? '']: [ok(), failed()] });
    t.status.set('cmd:g:busy', 'running');

    await t.external.detect(['cmd:g:a', 'cmd:g:b', 'cmd:g:busy']);

    expect(t.external.isUp('cmd:g:a')).toBe(true);
    expect(t.external.isUp('cmd:g:b')).toBe(false);
    expect(t.external.isUp('cmd:g:busy')).toBe(false);
    expect(t.lines()).toContain('● En marcha fuera de DevBar');
    t.external.shutdown();
  });

  it('stops polling once shut down', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.status.set('cmd:g:c', 'running');
    await t.external.launched('cmd:g:c');
    t.external.shutdown();
    const before = t.calls.length;

    await vi.advanceTimersByTimeAsync(5000);

    expect(t.calls).toHaveLength(before);
  });
});
