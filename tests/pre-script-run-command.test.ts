import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommandNodeRef,
  CommandReadyCondition,
} from '../src/domain-types.js';
import { defaultCommandNode } from '../src/pipeline-graph.js';
import { READY_POLL_MS } from '../src/pre-script/run-command.js';
import {
  flush,
  nodeBlock,
  nodeGroup,
  nodeRunner,
  nodeWorkflow,
} from './helpers/node-runtime.js';

const WEB = 'cmd:g:web';
const API = 'cmd:g:api';

function command(
  ready: CommandReadyCondition,
  extra: Partial<CommandNodeRef> = {},
): CommandNodeRef {
  return { ...defaultCommandNode('g', 'web'), ready, ...extra };
}

function single(ref: CommandNodeRef) {
  return nodeRunner([nodeWorkflow('w', [nodeBlock('b', [ref])])]);
}

async function tick(ms = READY_POLL_MS): Promise<void> {
  await flush();
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

describe('src/pre-script/run-command.ts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is ready on spawn as soon as the command starts', async () => {
    const { pm, runner, nodes } = single(command({ on: 'spawn' }));
    const result = await runner.run('w');
    expect(result).toMatchObject({ ok: true });
    expect(pm.started).toEqual([WEB]);
    expect(nodes('w')[0]).toMatchObject({ status: 'success', exitCode: null });
  });

  it('waits for a port, staying running meanwhile', async () => {
    const { pm, runner, ports, nodes } = single(
      command({ on: 'port', port: 5173 }),
    );
    const run = runner.run('w');
    await tick();
    expect(nodes('w')[0]?.status).toBe('running');
    ports.set(WEB, [8080]);
    await tick();
    expect(nodes('w')[0]?.status).toBe('running');
    ports.set(WEB, [5173]);
    await tick();
    expect(await run).toMatchObject({ ok: true });
    expect(pm.narration()).toContain(
      '── Comando «Web» listo: escucha en el puerto 5173 ──',
    );
  });

  it('is ready once the port answers on this machine, even when another process opened it', async () => {
    const { runner, open, nodes } = single(command({ on: 'port', port: 5432 }));
    const run = runner.run('w');
    await tick(1000);
    expect(nodes('w')[0]?.status).toBe('running');
    open.add(5432);
    await tick(1000);
    expect(await run).toMatchObject({ ok: true });
  });

  it('is ready once its check passes', async () => {
    const { pm, runner, nodes } = single(command({ on: 'check' }));
    pm.checks.set(WEB, false);
    const run = runner.run('w');
    await tick(1000);
    expect(nodes('w')[0]?.status).toBe('running');
    pm.checks.set(WEB, true);
    await tick(1000);
    expect(await run).toMatchObject({ ok: true });
    expect(pm.narration()).toContain(
      '── Comando «Web» listo: su comprobación pasa ──',
    );
  });

  it('fails and stops it when it waits for a check the command does not have', async () => {
    const { pm, runner, nodes } = single(command({ on: 'check' }));
    const run = runner.run('w');
    await tick(1000);
    expect(await run).toMatchObject({ ok: false });
    expect(pm.stopped).toContain(WEB);
    expect(nodes('w')[0]).toMatchObject({
      status: 'error',
      reason: 'El comando no tiene comprobación',
    });
  });

  it('does not count a passing check once the command has exited', async () => {
    const { pm, runner } = single(command({ on: 'check' }));
    pm.checks.set(WEB, false);
    const run = runner.run('w');
    await flush();
    pm.exit(WEB);
    pm.checks.set(WEB, true);
    await tick(1000);
    expect(await run).toMatchObject({ ok: false });
  });

  it('accepts any port when none is given', async () => {
    const { runner, ports } = single(command({ on: 'port', port: null }));
    const run = runner.run('w');
    ports.set(WEB, [3000]);
    await tick();
    expect(await run).toMatchObject({ ok: true });
  });

  it('is ready when a log line matches, ignoring colours', async () => {
    const { pm, runner, nodes } = single(
      command({ on: 'log', pattern: 'ready in \\d+' }),
    );
    const run = runner.run('w');
    await flush();
    pm.print(WEB, 'compiling');
    await flush();
    expect(nodes('w')[0]?.status).toBe('running');
    pm.print(WEB, '\u001b[32mREADY in 120\u001b[0m ms');
    expect(await run).toMatchObject({ ok: true });
  });

  it('is ready after a delay', async () => {
    const { runner, nodes } = single(command({ on: 'delay', secs: 3 }));
    const run = runner.run('w');
    await tick(2000);
    expect(nodes('w')[0]?.status).toBe('running');
    await tick(1000);
    expect(await run).toMatchObject({ ok: true });
  });

  it('fails when the command exits before it is ready', async () => {
    const { pm, runner, nodes } = single(command({ on: 'port', port: null }));
    const run = runner.run('w');
    await flush();
    pm.exit(WEB);
    await tick();
    expect(await run).toMatchObject({ ok: false });
    expect(nodes('w')[0]).toMatchObject({
      status: 'error',
      reason: 'Ha terminado antes de estar listo',
    });
  });

  it('fails and stops the command when it is not ready in time', async () => {
    const { pm, runner, nodes } = single(
      command({ on: 'port', port: null }, { readyTimeoutSecs: 2 }),
    );
    const run = runner.run('w');
    await tick(2000);
    expect(await run).toMatchObject({ ok: false });
    expect(pm.stopped).toContain(WEB);
    expect(nodes('w')[0]?.reason).toBe('No ha estado listo en 2 s');
  });

  it('adopts a command already running without starting or stopping it', async () => {
    const { pm, runner, confirmTarget } = nodeRunner(
      [
        nodeWorkflow('w', [
          nodeBlock('b', [
            command({ on: 'port', port: 1 }, { afterRun: 'stopIfStartedHere' }),
          ]),
        ]),
      ],
      {
        group: nodeGroup({
          commands: [
            { id: 'web', name: 'Web', command: 'serve', confirm: true },
          ],
        }),
      },
    );
    pm.states.set(WEB, 'running');
    expect(await runner.run('w')).toMatchObject({ ok: true });
    expect(pm.started).toEqual([]);
    expect(pm.stopped).toEqual([]);
    expect(confirmTarget).not.toHaveBeenCalled();
  });

  it('adopts a command someone else started while it waited for confirmation, never stopping it', async () => {
    const { pm, runner, confirmTarget, nodes } = nodeRunner(
      [
        nodeWorkflow('w', [
          nodeBlock('b', [
            command(
              { on: 'port', port: 1 },
              { afterRun: 'stopIfStartedHere', readyTimeoutSecs: 2 },
            ),
          ]),
        ]),
      ],
      {
        group: nodeGroup({
          commands: [
            { id: 'web', name: 'Web', command: 'serve', confirm: true },
          ],
        }),
      },
    );
    confirmTarget.mockImplementationOnce(() => {
      pm.states.set(WEB, 'running');
      return Promise.resolve(true);
    });
    const run = runner.run('w');
    await tick(3000);
    expect(await run).toMatchObject({ ok: true });
    expect(pm.started).toEqual([]);
    expect(pm.stopped).toEqual([]);
    expect(pm.getState(WEB).status).toBe('running');
    expect(nodes('w')[0]?.status).toBe('success');
    expect(pm.narration()).toContain('── Comando «Web» ya estaba en marcha ──');
  });

  it('asks the command confirmation and cancels when declined', async () => {
    const { pm, runner, confirmTarget, nodes } = nodeRunner(
      [nodeWorkflow('w', [nodeBlock('b', [command({ on: 'spawn' })])])],
      {
        confirm: false,
        group: nodeGroup({
          commands: [
            { id: 'web', name: 'Web', command: 'serve', confirm: true },
          ],
        }),
      },
    );
    expect(await runner.run('w')).toMatchObject({ cancelled: true });
    expect(confirmTarget).toHaveBeenCalledTimes(1);
    expect(pm.started).toEqual([]);
    expect(nodes('w')[0]?.status).toBe('cancelled');
  });

  it('stops the running siblings of a single-mode group first', async () => {
    const { pm, runner } = nodeRunner(
      [nodeWorkflow('w', [nodeBlock('b', [command({ on: 'spawn' })])])],
      { group: nodeGroup({ mode: 'single' }) },
    );
    pm.states.set(API, 'running');
    await runner.run('w');
    expect(pm.stopped).toEqual([API]);
    expect(pm.started).toEqual([WEB]);
  });

  it('hands a sibling stop that comes after a cancel a signal already aborted', async () => {
    const { pm, runner } = nodeRunner(
      [
        nodeWorkflow('w', [
          nodeBlock('b', [command({ on: 'spawn' }, { op: 'restart' })]),
        ]),
      ],
      { group: nodeGroup({ mode: 'single' }) },
    );
    pm.states.set(WEB, 'running');
    pm.states.set(API, 'running');
    let finish: (value: { ok: boolean }) => void = () => undefined;
    pm.stop.mockImplementationOnce((id: string) => {
      pm.states.set(id, 'stopped');
      return new Promise((resolve) => (finish = resolve));
    });
    const signals: (AbortSignal | undefined)[] = [];
    pm.stop.mockImplementationOnce((id: string, given?: AbortSignal) => {
      signals.push(given);
      pm.states.set(id, 'stopped');
      return Promise.resolve({ ok: true });
    });

    const running = runner.run('w');
    await flush();
    runner.stop('w');
    finish({ ok: true });

    expect(await running).toMatchObject({ cancelled: true });
    expect(signals[0]?.aborted).toBe(true);
  });

  it('stops a command, already stopped or not', async () => {
    const stop = command({ on: 'spawn' }, { op: 'stop' });
    const { pm, runner } = single(stop);
    pm.states.set(WEB, 'running');
    expect(await runner.run('w')).toMatchObject({ ok: true });
    expect(pm.getState(WEB).status).toBe('stopped');
    expect(await runner.run('w')).toMatchObject({ ok: true });
  });

  it('counts a stop whose stop command was declined after its process ended as done', async () => {
    const stop = command({ on: 'spawn' }, { op: 'stop' });
    const { pm, runner, nodes } = single(stop);
    pm.states.set(WEB, 'running');
    pm.stop.mockImplementationOnce((id: string) => {
      pm.states.set(id, 'stopped');
      return Promise.resolve({ ok: false, cancelled: true });
    });

    expect(await runner.run('w')).toMatchObject({ ok: true });
    expect(nodes('w')[0]).toMatchObject({ status: 'success' });
  });

  it('gives a stop a signal that a cancel aborts', async () => {
    const stop = command({ on: 'spawn' }, { op: 'stop' });
    const { pm, runner, nodes } = single(stop);
    pm.states.set(WEB, 'running');
    let signal: AbortSignal | undefined;
    pm.stop.mockImplementationOnce((_id: string, given?: AbortSignal) => {
      signal = given;
      return new Promise((resolve) =>
        given?.addEventListener('abort', () => resolve({ ok: false })),
      );
    });

    const running = runner.run('w');
    await flush();
    runner.stop('w');

    expect(await running).toMatchObject({ cancelled: true });
    expect(signal?.aborted).toBe(true);
    expect(nodes('w')[0]).toMatchObject({ status: 'cancelled' });
    expect(JSON.stringify(nodes('w')[0])).not.toMatch(/No se ha podido/);
  });

  it('restarts a running command: stop, then start and wait', async () => {
    const { pm, runner } = single(
      command(
        { on: 'spawn' },
        { op: 'restart', afterRun: 'stopIfStartedHere' },
      ),
    );
    pm.states.set(WEB, 'running');
    expect(await runner.run('w')).toMatchObject({ ok: true });
    expect(pm.stopped).toEqual([WEB, WEB]);
    expect(pm.started).toEqual([WEB]);
  });

  it('fails a restart whose stop fails, without starting the command', async () => {
    const { pm, runner, ports, nodes } = single(
      command({ on: 'port', port: null }, { op: 'restart' }),
    );
    pm.states.set(WEB, 'running');
    ports.set(WEB, [3000]);
    pm.stop.mockImplementationOnce((processId: string) => {
      pm.stopped.push(processId);
      return Promise.resolve({ ok: false, error: 'sigue vivo' });
    });
    expect(await runner.run('w')).toMatchObject({ ok: false });
    expect(pm.started).toEqual([]);
    expect(nodes('w')[0]).toMatchObject({
      status: 'error',
      reason: 'No se ha podido reiniciar: sigue vivo',
    });
  });

  it('keeps a command with afterRun keep running once the run ends', async () => {
    const { pm, runner } = single(command({ on: 'spawn' }));
    await runner.run('w');
    expect(pm.getState(WEB).status).toBe('running');
    expect(pm.stopped).toEqual([]);
  });

  it('stops a command it started with stopIfStartedHere once the run ends, whatever the result', async () => {
    const { pm, runner } = nodeRunner([
      nodeWorkflow('w', [
        nodeBlock('b', [
          command({ on: 'spawn' }, { afterRun: 'stopIfStartedHere' }),
        ]),
        nodeBlock('c', [{ groupId: 'g', scriptId: 'S' }]),
      ]),
    ]);
    const run = runner.run('w');
    await flush();
    expect(pm.getState(WEB).status).toBe('running');
    pm.finish('pre:g:S', 1);
    expect(await run).toMatchObject({ ok: false });
    expect(pm.stopped).toEqual([WEB]);
  });

  it('starts again the command a failed run stopped when retried from a later block', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [
        nodeBlock('b', [
          command({ on: 'spawn' }, { afterRun: 'stopIfStartedHere' }),
        ]),
        nodeBlock('m', [{ kind: 'action', groupId: 'g', actionId: 'A' }]),
        nodeBlock('c', [{ groupId: 'g', scriptId: 'S' }]),
      ]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.finish('act:g:A', 0);
    await flush();
    pm.finish('pre:g:S', 1);
    expect(await run).toMatchObject({ ok: false });
    expect(pm.getState(WEB).status).toBe('stopped');
    const retry = runner.retryFrom('w', 'c');
    await flush();
    expect(pm.getState(WEB).status).toBe('running');
    expect(pm.started).toEqual([WEB, 'act:g:A', 'pre:g:S', WEB, 'act:g:A']);
    pm.finish('act:g:A', 0);
    await flush();
    expect(pm.started.at(-1)).toBe('pre:g:S');
    expect(pm.getState(WEB).status).toBe('running');
    pm.finish('pre:g:S', 0);
    expect(await retry).toMatchObject({ ok: true });
    expect(pm.stopped).toEqual([WEB, WEB]);
    expect(nodes('w').map((node) => node.status)).toEqual([
      'success',
      'success',
      'success',
    ]);
  });

  it('is not affected by the command exiting after it was ready', async () => {
    const { pm, runner } = nodeRunner([
      nodeWorkflow('w', [
        nodeBlock('b', [command({ on: 'spawn' })]),
        nodeBlock('c', [{ groupId: 'g', scriptId: 'S' }]),
      ]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.exit(WEB);
    await tick();
    pm.finish('pre:g:S', 0);
    expect(await run).toMatchObject({ ok: true });
  });

  it('stops a command still not ready when the run is cancelled', async () => {
    const { pm, runner, nodes } = single(command({ on: 'port', port: null }));
    const run = runner.run('w');
    await flush();
    runner.stop('w');
    expect(await run).toMatchObject({ cancelled: true });
    expect(pm.stopped).toEqual([WEB]);
    expect(nodes('w')[0]?.status).toBe('cancelled');
  });

  it('narrates steps, not scripts, for a workflow that runs more than scripts', async () => {
    const { pm, runner } = nodeRunner([
      nodeWorkflow('w', [
        nodeBlock('b', [command({ on: 'spawn' })]),
        nodeBlock('c', [{ groupId: 'g', scriptId: 'S' }]),
      ]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.finish('pre:g:S', 1);
    await run;
    const retry = runner.retryFrom('w', 'c');
    await flush();
    pm.finish('pre:g:S', 0);
    await retry;
    expect(pm.narration()).toEqual(
      expect.arrayContaining([
        '── Workflow «w» iniciado (2 pasos) ──',
        '── Bloque 1/2 iniciando (1 paso) ──',
        '── Bloque 2/2 iniciando (1 script) ──',
        '── Workflow «w» fallido: 1 paso con error (0s) ──',
        '── Workflow «w»: reintento (1 paso) ──',
      ]),
    );
  });

  it('fails when the command cannot start', async () => {
    const { pm, runner, nodes } = single(command({ on: 'spawn' }));
    pm.startError = 'boom';
    expect(await runner.run('w')).toMatchObject({ ok: false });
    expect(nodes('w')[0]?.reason).toBe('No ha podido arrancar: boom');
  });
});
