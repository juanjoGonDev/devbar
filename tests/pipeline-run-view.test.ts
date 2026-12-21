import { describe, expect, it } from 'vitest';
import { nodeCaption, nodeRefOf } from '../renderer/pipeline/run-view.js';
import { defaultCommandNode } from '../src/pipeline-graph.js';
import type { WorkflowScriptRunState } from '../src/ipc-contract.js';

const RUN = {
  blockId: 'b',
  startedAt: 1_000,
  finishedAt: null,
  exitCode: null,
} as const;

function commandState(
  status: WorkflowScriptRunState['status'],
  op: 'start' | 'stop' = 'start',
): WorkflowScriptRunState {
  return {
    ...defaultCommandNode('back', 'api'),
    op,
    ...RUN,
    status,
    finishedAt: status === 'running' ? null : 4_000,
  };
}

describe('renderer/pipeline/run-view.ts', () => {
  it('says a starting command is waiting until it is ready', () => {
    expect(nodeCaption(commandState('running'), 13_000)).toBe(
      'esperando a que esté listo · 0:12',
    );
    expect(nodeCaption(commandState('success'), 13_000)).toBe('listo');
  });

  it('captions a stop like any other step', () => {
    expect(nodeCaption(commandState('running', 'stop'), 13_000)).toBe(
      'ejecutando · 0:12',
    );
    expect(nodeCaption(commandState('success', 'stop'), 13_000)).toBe('3s');
  });

  it('strips the run fields off a node state', () => {
    expect(nodeRefOf(commandState('success'))).toEqual(
      defaultCommandNode('back', 'api'),
    );
    expect(
      nodeRefOf({
        kind: 'workflow',
        workflowId: 'child',
        ...RUN,
        status: 'running',
      }),
    ).toEqual({ kind: 'workflow', workflowId: 'child' });
    expect(
      nodeRefOf({ groupId: 'g', scriptId: 's', ...RUN, status: 'running' }),
    ).toEqual({ groupId: 'g', scriptId: 's' });
  });
});
