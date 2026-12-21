import { describe, expect, it } from 'vitest';
import type { PipelineBlock, WorkflowNodeRef } from '../src/domain-types.js';
import { MAX_WORKFLOW_DEPTH } from '../src/pipeline-graph.js';
import type { RunOrigin } from '../src/run-origin.js';
import {
  flush,
  nodeBlock,
  nodeGroup,
  nodeRunner,
  nodeWorkflow,
} from './helpers/node-runtime.js';

const AI_ORIGIN: RunOrigin = {
  via: 'mcp',
  clientId: 'c1',
  clientName: 'Asistente',
  callId: 'k1',
};

const call = (workflowId: string): WorkflowNodeRef => ({
  kind: 'workflow',
  workflowId,
});
const script = (id = 'S'): PipelineBlock =>
  nodeBlock(id, [{ groupId: 'g', scriptId: 'S' }]);

function parentAndChild() {
  return nodeRunner([
    nodeWorkflow('A', [nodeBlock('b', [call('B')])], { name: 'Padre' }),
    nodeWorkflow('B', [script()], {
      name: 'Hijo',
      enabled: false,
      trigger: { kind: 'manual', confirm: true },
    }),
  ]);
}

describe('src/pre-script/run-workflow.ts', () => {
  it('runs a disabled child after asking its manual confirmation', async () => {
    const { pm, runner, confirmWorkflow, nodes } = parentAndChild();
    const run = runner.run('A', 'manual', AI_ORIGIN);
    await flush();
    expect(confirmWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'B' }),
      AI_ORIGIN,
      expect.any(AbortSignal),
    );
    expect(runner.isRunning('B')).toBe(true);
    expect(nodes('A')[0]?.status).toBe('running');
    pm.finish('pre:g:S', 0);
    expect(await run).toMatchObject({ ok: true });
    expect(nodes('A')[0]?.status).toBe('success');
    expect(pm.narration()).toEqual(
      expect.arrayContaining([
        '── Workflow «Hijo» iniciando ──',
        '── Workflow «Hijo» completado ──',
      ]),
    );
  });

  it('cancels the node without running the child when its confirmation is declined', async () => {
    const { pm, runner, confirmWorkflow, nodes } = parentAndChild();
    confirmWorkflow.mockResolvedValueOnce(false);
    expect(await runner.run('A')).toMatchObject({ cancelled: true });
    expect(pm.started).toEqual([]);
    expect(runner.runState('B')).toBeNull();
    expect(nodes('A')[0]?.status).toBe('cancelled');
  });

  it('closes the called workflow confirmation when its only caller gives up', async () => {
    const { runner, confirmWorkflow } = parentAndChild();
    confirmWorkflow.mockReturnValueOnce(new Promise<boolean>(() => undefined));
    const run = runner.run('A');
    await flush();
    const call = confirmWorkflow.mock.calls[0] as unknown[] | undefined;
    const signal = call?.[2] as AbortSignal | undefined;
    expect(signal?.aborted).toBe(false);
    runner.stop('A');
    await run;
    expect(signal?.aborted).toBe(true);
  });

  it('does not run the child when the parent is cancelled while it asks', async () => {
    const { pm, runner, confirmWorkflow, nodes } = parentAndChild();
    let answer: (value: boolean) => void = () => undefined;
    confirmWorkflow.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    const run = runner.run('A');
    await flush();
    runner.stop('A');
    expect(await run).toMatchObject({ cancelled: true });
    expect(nodes('A')[0]?.status).toBe('cancelled');
    answer(true);
    await flush();
    expect(pm.started).toEqual([]);
    expect(runner.isRunning('B')).toBe(false);
  });

  it('asks again for a child abandoned while it asked when another parent calls it', async () => {
    const { pm, runner, confirmWorkflow } = nodeRunner([
      nodeWorkflow('A', [nodeBlock('b', [call('B')])]),
      nodeWorkflow('C', [nodeBlock('b', [call('B')])]),
      nodeWorkflow('B', [script()], {
        trigger: { kind: 'manual', confirm: true },
      }),
    ]);
    let answer: (value: boolean) => void = () => undefined;
    confirmWorkflow.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    const first = runner.run('A');
    await flush();
    runner.stop('A');
    expect(await first).toMatchObject({ cancelled: true });
    const second = runner.run('C');
    await flush();
    expect(confirmWorkflow).toHaveBeenCalledTimes(2);
    answer(true);
    await flush();
    expect(pm.started).toEqual(['pre:g:S']);
    pm.finish('pre:g:S', 0);
    expect(await second).toMatchObject({ ok: true });
  });

  it('reads a child that ends with warnings as a warning', async () => {
    const { pm, runner, nodes } = parentAndChild();
    const run = runner.run('A');
    await flush();
    pm.print('pre:g:S', 'warning: slow');
    pm.finish('pre:g:S', 0);
    expect(await run).toMatchObject({ ok: true, warned: true });
    expect(nodes('A')[0]?.status).toBe('warning');
  });

  it('fails the node when the child fails', async () => {
    const { pm, runner, nodes } = parentAndChild();
    const run = runner.run('A');
    await flush();
    pm.finish('pre:g:S', 1);
    expect(await run).toMatchObject({ ok: false });
    expect(nodes('A')[0]).toMatchObject({
      status: 'error',
      reason: 'Workflow «Hijo» fallido',
    });
  });

  it('cancels the node when the child is cancelled', async () => {
    const { runner, nodes } = parentAndChild();
    const run = runner.run('A');
    await flush();
    runner.stop('B');
    expect(await run).toMatchObject({ cancelled: true });
    expect(nodes('A')[0]?.status).toBe('cancelled');
  });

  it('cancels a child it started when the parent is cancelled', async () => {
    const { runner } = parentAndChild();
    const run = runner.run('A');
    await flush();
    runner.stop('A');
    expect(await run).toMatchObject({ cancelled: true });
    expect(runner.runState('B')?.status).toBe('cancelled');
  });

  it('adopts a child already running and leaves it running on cancel', async () => {
    const { pm, runner, nodes, confirmWorkflow } = parentAndChild();
    const child = runner.run('B', 'startup');
    await flush();
    const run = runner.run('A');
    await flush();
    expect(pm.started).toEqual(['pre:g:S']);
    expect(confirmWorkflow).not.toHaveBeenCalled();
    expect(pm.narration()).toContain(
      '── Workflow «Hijo» ya estaba en curso: se espera a que termine ──',
    );
    runner.stop('A');
    expect(await run).toMatchObject({ cancelled: true });
    expect(runner.isRunning('B')).toBe(true);
    expect(nodes('A')[0]?.status).toBe('cancelled');
    pm.finish('pre:g:S', 0);
    expect(await child).toMatchObject({ ok: true });
  });

  it('keeps a child another parent adopted running when its starter is cancelled', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('P1', [nodeBlock('b', [call('C')])]),
      nodeWorkflow('P2', [nodeBlock('b', [call('C')])]),
      nodeWorkflow('C', [script()], { name: 'Hijo' }),
    ]);
    const first = runner.run('P1');
    await flush();
    const second = runner.run('P2');
    await flush();
    runner.stop('P1');
    expect(await first).toMatchObject({ cancelled: true });
    expect(runner.isRunning('C')).toBe(true);
    expect(nodes('P2')[0]?.status).toBe('running');
    pm.finish('pre:g:S', 0);
    expect(await second).toMatchObject({ ok: true });
    expect(nodes('P2')[0]?.status).toBe('success');
    expect(runner.runState('C')?.status).toBe('success');
  });

  it('cancels a shared child once no parent waits for it', async () => {
    const { runner } = nodeRunner([
      nodeWorkflow('P1', [nodeBlock('b', [call('C')])]),
      nodeWorkflow('P2', [nodeBlock('b', [call('C')])]),
      nodeWorkflow('C', [script()]),
    ]);
    const first = runner.run('P1');
    await flush();
    const second = runner.run('P2');
    await flush();
    runner.stop('P2');
    expect(await second).toMatchObject({ cancelled: true });
    expect(runner.isRunning('C')).toBe(true);
    runner.stop('P1');
    expect(await first).toMatchObject({ cancelled: true });
    expect(runner.runState('C')?.status).toBe('cancelled');
  });

  it('adopts the result of a child already running', async () => {
    const { pm, runner } = parentAndChild();
    void runner.run('B', 'startup');
    await flush();
    const run = runner.run('A');
    await flush();
    pm.finish('pre:g:S', 0);
    expect(await run).toMatchObject({ ok: true });
  });

  it('refuses a call that closes a loop, naming it', async () => {
    const { runner, nodes } = nodeRunner([
      nodeWorkflow('A', [nodeBlock('b', [call('B')])], { name: 'Uno' }),
      nodeWorkflow('B', [nodeBlock('b', [call('A')])], { name: 'Dos' }),
    ]);
    expect(await runner.run('A')).toMatchObject({ ok: false });
    expect(nodes('B')[0]).toMatchObject({
      status: 'error',
      reason: 'Bucle de workflows: Uno → Dos → Uno',
    });
    expect(nodes('A')[0]?.reason).toBe('Workflow «Dos» fallido');
  });

  it('refuses to adopt a run that is already waiting on the caller', async () => {
    const group = nodeGroup({
      preScripts: [
        { id: 'S', name: 'S', command: 'true' },
        { id: 'T', name: 'T', command: 'true' },
      ],
    });
    const { pm, runner, nodes } = nodeRunner(
      [
        nodeWorkflow(
          'X',
          [
            nodeBlock('s', [{ groupId: 'g', scriptId: 'S' }]),
            nodeBlock('c', [call('Y')]),
          ],
          { name: 'Equis' },
        ),
        nodeWorkflow(
          'Y',
          [
            nodeBlock('s', [{ groupId: 'g', scriptId: 'T' }]),
            nodeBlock('c', [call('X')]),
          ],
          { name: 'Ye' },
        ),
      ],
      { group },
    );
    const x = runner.run('X');
    const y = runner.run('Y');
    await flush();
    pm.finish('pre:g:S', 0);
    await flush();
    expect(nodes('X')[1]?.status).toBe('running');
    pm.finish('pre:g:T', 0);
    expect(await y).toMatchObject({ ok: false });
    expect(await x).toMatchObject({ ok: false });
    expect(nodes('Y')[1]).toMatchObject({
      status: 'error',
      reason: 'Bucle de workflows: Ye → Equis → Ye',
    });
  });

  it('refuses to nest workflows deeper than the limit', async () => {
    const ids = Array.from(
      { length: MAX_WORKFLOW_DEPTH + 1 },
      (_, i) => `W${i}`,
    );
    const workflows = ids.map((id, i) =>
      nodeWorkflow(id, [
        i + 1 < ids.length
          ? nodeBlock('b', [call(ids[i + 1] ?? '')])
          : script(),
      ]),
    );
    const { pm, runner, nodes } = nodeRunner(workflows);
    expect(await runner.run('W0')).toMatchObject({ ok: false });
    expect(nodes(`W${MAX_WORKFLOW_DEPTH - 1}`)[0]?.reason).toBe(
      'Demasiados workflows anidados',
    );
    expect(pm.started).toEqual([]);
  });

  it('skips a call to a workflow that no longer exists', async () => {
    const { runner } = nodeRunner([
      nodeWorkflow('A', [nodeBlock('b', [call('gone')])]),
    ]);
    expect(await runner.run('A')).toMatchObject({ ok: true });
  });

  it('runs the whole child again when retried from its block', async () => {
    const { pm, runner } = parentAndChild();
    const run = runner.run('A');
    await flush();
    pm.finish('pre:g:S', 1);
    await run;
    const retry = runner.retryFrom('A', 'b');
    await flush();
    expect(pm.started).toEqual(['pre:g:S', 'pre:g:S']);
    pm.finish('pre:g:S', 0);
    expect(await retry).toMatchObject({ ok: true });
  });
});
