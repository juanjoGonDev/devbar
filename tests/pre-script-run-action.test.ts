import { describe, expect, it } from 'vitest';
import type { ActionNodeRef } from '../src/domain-types.js';
import {
  flush,
  nodeBlock,
  nodeGroup,
  nodeRunner,
  nodeWorkflow,
} from './helpers/node-runtime.js';

const DEPLOY: ActionNodeRef = { kind: 'action', groupId: 'g', actionId: 'A' };
const CLEAN: ActionNodeRef = { kind: 'action', groupId: 'g', actionId: 'B' };

function withConfirm() {
  return nodeGroup({
    actions: [{ id: 'A', name: 'Desplegar', command: 'deploy', confirm: true }],
  });
}

describe('src/pre-script/run-one.ts', () => {
  it('runs an action and succeeds on a clean exit', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY])]),
    ]);
    const run = runner.run('w');
    await flush();
    expect(pm.started).toEqual(['act:g:A']);
    expect(nodes('w')[0]?.status).toBe('running');
    pm.finish('act:g:A', 0);
    expect(await run).toMatchObject({ ok: true });
    expect(nodes('w')[0]).toMatchObject({ status: 'success', exitCode: 0 });
  });

  it('fails the node when the action exits with an error', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY])]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.finish('act:g:A', 2);
    expect(await run).toMatchObject({ ok: false });
    expect(nodes('w')[0]).toMatchObject({ status: 'error', exitCode: 2 });
  });

  it('marks a clean exit with a warning line as a warning', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY])]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.print('act:g:A', 'Warning: deprecated');
    pm.finish('act:g:A', 0);
    expect(await run).toMatchObject({ ok: true, warned: true });
    expect(nodes('w')[0]?.status).toBe('warning');
  });

  it('asks the action confirmation before starting it', async () => {
    const { pm, runner, confirmTarget } = nodeRunner(
      [nodeWorkflow('w', [nodeBlock('b', [DEPLOY])])],
      { group: withConfirm() },
    );
    const run = runner.run('w');
    await flush();
    expect(confirmTarget).toHaveBeenCalledTimes(1);
    pm.finish('act:g:A', 0);
    expect(await run).toMatchObject({ ok: true });
  });

  it('cancels the node when the action confirmation is declined', async () => {
    const { pm, runner, nodes } = nodeRunner(
      [nodeWorkflow('w', [nodeBlock('b', [DEPLOY])])],
      { group: withConfirm(), confirm: false },
    );
    expect(await runner.run('w')).toMatchObject({ cancelled: true });
    expect(pm.started).toEqual([]);
    expect(nodes('w')[0]?.status).toBe('cancelled');
  });

  it('refuses an action that is still running', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY])]),
    ]);
    pm.states.set('act:g:A', 'running');
    expect(await runner.run('w')).toMatchObject({ ok: false });
    expect(nodes('w')[0]).toMatchObject({
      status: 'error',
      reason: 'Ya se está ejecutando (¿en otro workflow?)',
    });
  });

  it('stops a running sibling action when another fails in a «Todos OK» block', async () => {
    const { pm, runner, nodes } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY, CLEAN])]),
    ]);
    const run = runner.run('w');
    await flush();
    pm.finish('act:g:A', 1);
    expect(await run).toMatchObject({ ok: false });
    expect(pm.stopped).toEqual(['act:g:B']);
    expect(nodes('w')[1]?.status).toBe('cancelled');
  });

  it('stops a running action when the run is cancelled', async () => {
    const { pm, runner } = nodeRunner([
      nodeWorkflow('w', [nodeBlock('b', [DEPLOY])]),
    ]);
    const run = runner.run('w');
    await flush();
    runner.stop('w');
    expect(await run).toMatchObject({ cancelled: true });
    expect(pm.stopped).toEqual(['act:g:A']);
  });

  it('skips an action that no longer exists', async () => {
    const { runner, nodes } = nodeRunner([
      nodeWorkflow('w', [
        nodeBlock('b', [{ kind: 'action', groupId: 'g', actionId: 'gone' }]),
      ]),
    ]);
    expect(await runner.run('w')).toMatchObject({ ok: true });
    expect(nodes('w')[0]?.status).toBe('success');
  });
});
