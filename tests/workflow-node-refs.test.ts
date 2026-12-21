import { describe, expect, it } from 'vitest';
import type {
  Group,
  PipelineBlock,
  PipelineNodeRef,
  Workflow,
} from '../src/domain-types.js';
import {
  DEFAULT_COMMAND_READY_TIMEOUT_SECS,
  calledWorkflowIds,
  defaultCommandNode,
  describeWorkflowCycle,
  findWorkflowCycle,
  normalizeNodeRef,
  normalizePipeline,
  parseNodeRef,
  pipelineRefKey,
  validatePipeline,
  workflowCallCycle,
} from '../src/pipeline-graph.js';
import { nodeProcessId } from '../src/compound-id.js';
import { prunePipelineRefs } from '../src/groups/pipeline-ops.js';
import {
  normalizeWorkflows,
  pruneWorkflowRefs,
  validateWorkflow,
} from '../src/workflows.js';
import { normalizeGroup } from '../src/groups-model.js';
import { graph } from './helpers/pipeline.js';

function nodes(id: string, refs: PipelineNodeRef[]): PipelineBlock {
  return { id, scripts: refs, x: 0, y: 0, requireAll: true };
}

function calls(...workflowIds: string[]): PipelineBlock[] {
  return workflowIds.map((workflowId, index) =>
    nodes(`b${index}`, [{ kind: 'workflow', workflowId }]),
  );
}

function workflow(id: string, ...callees: string[]): Workflow {
  const blocks = calls(...callees);
  return {
    id,
    name: id.toUpperCase(),
    enabled: true,
    hidden: false,
    trigger: { kind: 'manual', confirm: false },
    graph: {
      blocks,
      edges: blocks.map((b) => ({ from: 'trigger', to: b.id })),
    },
  };
}

describe('src/pipeline-graph/node-ref.ts', () => {
  it('keeps the key a stored script always had', () => {
    expect(pipelineRefKey({ groupId: 'g', scriptId: 's' })).toBe('g::s');
    expect(
      pipelineRefKey({ kind: 'script', groupId: 'g', scriptId: 's' }),
    ).toBe('g::s');
  });

  it('keys a command with its operation, so start and stop can coexist', () => {
    const start = defaultCommandNode('g', 'api');
    const stop = { ...start, op: 'stop' as const };
    expect(pipelineRefKey(start)).not.toBe(pipelineRefKey(stop));
    expect(
      pipelineRefKey({ kind: 'action', groupId: 'g', actionId: 'a' }),
    ).toBe('act::g::a');
    expect(pipelineRefKey({ kind: 'workflow', workflowId: 'w' })).toBe('wf::w');
  });

  it('reads a command node with every default filled in', () => {
    expect(
      parseNodeRef({
        kind: 'command',
        groupId: 'g',
        commandId: 'api',
        op: 'start',
      }),
    ).toEqual({
      ok: true,
      value: {
        kind: 'command',
        groupId: 'g',
        commandId: 'api',
        op: 'start',
        ready: { on: 'port', port: null },
        readyTimeoutSecs: DEFAULT_COMMAND_READY_TIMEOUT_SECS,
        afterRun: 'keep',
      },
    });
  });

  it('reads a command node that waits for its check', () => {
    const parsed = parseNodeRef({
      kind: 'command',
      groupId: 'g',
      commandId: 'db',
      op: 'start',
      ready: { on: 'check' },
    });
    expect(parsed.ok && parsed.value).toMatchObject({ ready: { on: 'check' } });
  });

  it('refuses a command node whose settings do not hold', () => {
    const base = { kind: 'command', groupId: 'g', commandId: 'api' };
    expect(parseNodeRef({ ...base, op: 'boom' }).ok).toBe(false);
    expect(
      parseNodeRef({ ...base, op: 'start', ready: { on: 'port', port: 70000 } })
        .ok,
    ).toBe(false);
    expect(
      parseNodeRef({ ...base, op: 'start', ready: { on: 'log', pattern: '(' } })
        .ok,
    ).toBe(false);
    expect(
      parseNodeRef({ ...base, op: 'start', ready: { on: 'delay', secs: 0 } })
        .ok,
    ).toBe(false);
    expect(parseNodeRef({ ...base, op: 'start', afterRun: 'forever' }).ok).toBe(
      false,
    );
    expect(parseNodeRef({ kind: 'mystery' })).toEqual({
      ok: false,
      error: 'Tipo de nodo desconocido',
    });
  });

  it('refuses a started command whose delay readiness is not shorter than its timeout', () => {
    const base = { kind: 'command', groupId: 'g', commandId: 'api' };
    const refused = {
      ok: false,
      error: 'La espera de «listo» debe ser menor que el tiempo máximo',
    };
    for (const op of ['start', 'restart'])
      for (const secs of [30, 45])
        expect(
          parseNodeRef({
            ...base,
            op,
            ready: { on: 'delay', secs },
            readyTimeoutSecs: 30,
          }),
        ).toEqual(refused);
    expect(
      parseNodeRef({
        ...base,
        op: 'start',
        ready: { on: 'delay', secs: 29 },
        readyTimeoutSecs: 30,
      }).ok,
    ).toBe(true);
    expect(
      parseNodeRef({
        ...base,
        op: 'start',
        ready: { on: 'delay', secs: 120 },
        readyTimeoutSecs: null,
      }).ok,
    ).toBe(true);
    expect(
      parseNodeRef({
        ...base,
        op: 'stop',
        ready: { on: 'delay', secs: 120 },
        readyTimeoutSecs: 30,
      }).ok,
    ).toBe(true);
    expect(
      validatePipeline({
        blocks: [
          nodes('A', [
            {
              ...defaultCommandNode('g', 'api'),
              ready: { on: 'delay' as const, secs: 90 },
            },
          ]),
        ],
        edges: [{ from: 'trigger', to: 'A' }],
      }),
    ).toEqual(refused);
  });

  it('raises the timeout of a delay readiness that outlasts it on a lenient read', () => {
    const base = {
      kind: 'command',
      groupId: 'g',
      commandId: 'api',
      op: 'start',
    };
    expect(
      normalizeNodeRef({
        ...base,
        ready: { on: 'delay', secs: 90 },
        readyTimeoutSecs: 30,
      }),
    ).toMatchObject({
      ready: { on: 'delay', secs: 90 },
      readyTimeoutSecs: 90 + DEFAULT_COMMAND_READY_TIMEOUT_SECS,
    });
    expect(
      normalizeNodeRef({
        ...base,
        ready: { on: 'delay', secs: 3590 },
        readyTimeoutSecs: 60,
      }),
    ).toMatchObject({ readyTimeoutSecs: 3600 });
    expect(
      normalizeNodeRef({
        ...base,
        ready: { on: 'delay', secs: 3600 },
        readyTimeoutSecs: 60,
      }),
    ).toMatchObject({ readyTimeoutSecs: null });
    expect(
      normalizeNodeRef({ ...base, ready: { on: 'delay', secs: 90 } }),
    ).toMatchObject({
      readyTimeoutSecs: 90 + DEFAULT_COMMAND_READY_TIMEOUT_SECS,
    });
  });

  it('falls back to defaults one setting at a time on a lenient read', () => {
    expect(
      normalizeNodeRef({
        kind: 'command',
        groupId: 'g',
        commandId: 'api',
        op: 'stop',
        ready: { on: 'port', port: -1 },
      }),
    ).toEqual({ ...defaultCommandNode('g', 'api'), op: 'stop' });
    expect(normalizeNodeRef({ kind: 'mystery', groupId: 'g' })).toBeNull();
  });

  it('keeps every kind of node through a store read', () => {
    const refs: PipelineNodeRef[] = [
      { groupId: 'g', scriptId: 's' },
      { kind: 'action', groupId: 'g', actionId: 'a' },
      defaultCommandNode('g', 'api'),
      { kind: 'workflow', workflowId: 'w' },
    ];
    const pipeline = {
      blocks: [nodes('A', refs)],
      edges: [{ from: 'trigger', to: 'A' }],
    };
    expect(normalizePipeline(pipeline)).toEqual(pipeline);
    expect(validatePipeline(pipeline)).toEqual({ ok: true, pipeline });
  });

  it('names the process whose log a node shows', () => {
    expect(nodeProcessId({ groupId: 'g', scriptId: 's' })).toBe('pre:g:s');
    expect(nodeProcessId({ kind: 'action', groupId: 'g', actionId: 'a' })).toBe(
      'act:g:a',
    );
    expect(nodeProcessId(defaultCommandNode('g', 'api'))).toBe('cmd:g:api');
    expect(nodeProcessId({ kind: 'workflow', workflowId: 'w' })).toBeNull();
  });
});

describe('src/pipeline-graph/workflow-calls.ts', () => {
  it('lists each called workflow once', () => {
    expect(calledWorkflowIds(workflow('a', 'b', 'c').graph)).toEqual([
      'b',
      'c',
    ]);
  });

  it('finds a workflow calling itself', () => {
    const list = [workflow('a')];
    expect(workflowCallCycle(list, 'a', 'a')).toEqual(['a', 'a']);
  });

  it('finds an indirect loop and spells it out', () => {
    const list = [workflow('a', 'b'), workflow('b', 'c'), workflow('c')];
    const cycle = workflowCallCycle(list, 'c', 'a');
    expect(cycle).toEqual(['c', 'a', 'b', 'c']);
    expect(describeWorkflowCycle(cycle ?? [], list)).toBe('C → A → B → C');
  });

  it('accepts a diamond, which is no loop', () => {
    const list = [
      workflow('a', 'b', 'c'),
      workflow('b', 'd'),
      workflow('c', 'd'),
      workflow('d'),
    ];
    expect(findWorkflowCycle(list, workflow('a', 'b', 'c'))).toBeNull();
  });

  it('checks a candidate in place of the stored version of itself', () => {
    const list = [workflow('a', 'b'), workflow('b')];
    expect(findWorkflowCycle(list, workflow('b', 'a'))).toEqual([
      'b',
      'a',
      'b',
    ]);
  });
});

describe('src/workflows.ts with workflow nodes', () => {
  it('refuses to save a workflow that closes a loop', () => {
    const others = [workflow('a', 'b'), workflow('b')];
    expect(validateWorkflow(workflow('b', 'a'), { others })).toEqual({
      ok: false,
      error: 'Crearía un bucle: B → A → B',
    });
  });

  it('refuses a workflow that runs itself', () => {
    expect(validateWorkflow(workflow('a', 'a'), { others: [] })).toEqual({
      ok: false,
      error: 'Crearía un bucle: A → A',
    });
  });

  it('refuses a node to a missing workflow when asked to check', () => {
    expect(
      validateWorkflow(workflow('a', 'ghost'), {
        others: [],
        workflowExists: () => false,
      }),
    ).toEqual({
      ok: false,
      error: 'Un bloque referencia un workflow inexistente',
    });
  });

  it('drops the node that would loop when reading the store', () => {
    const [a, b] = normalizeWorkflows([workflow('a', 'b'), workflow('b', 'a')]);
    expect(calledWorkflowIds(a?.graph ?? graph([], []))).toEqual(['b']);
    expect(b?.graph).toEqual({ blocks: [], edges: [] });
  });

  it('drops nodes to workflows that no longer exist on persist', () => {
    const [a] = pruneWorkflowRefs([workflow('a', 'gone')], []);
    expect(a?.graph.blocks).toEqual([]);
  });
});

describe('src/groups/pipeline-ops.ts with every kind of node', () => {
  const group: Group = {
    ...normalizeGroup({ id: 'g', name: 'G', path: '/tmp' }),
    preScripts: [],
    actions: [
      {
        id: 'a',
        name: 'A',
        icon: null,
        iconColor: null,
        command: 'x',
        args: [],
        env: [],
        inheritGroupEnv: true,
        schedule: { enabled: false, rules: [], interval: null },
        confirm: false,
        confirmSecs: null,
        confirmOnTimeout: 'cancel',
      },
    ],
    commands: [],
  };

  it('keeps an action that exists and drops a command that does not', () => {
    const pipeline = {
      blocks: [
        nodes('A', [{ kind: 'action', groupId: 'g', actionId: 'a' }]),
        nodes('B', [defaultCommandNode('g', 'missing')]),
      ],
      edges: [
        { from: 'trigger', to: 'A' },
        { from: 'A', to: 'B' },
      ],
    };
    const pruned = prunePipelineRefs(pipeline, [group]);
    expect(pruned.blocks.map((b) => b.id)).toEqual(['A']);
  });

  it('leaves workflow nodes to the workflow list', () => {
    const pipeline = {
      blocks: calls('w'),
      edges: [{ from: 'trigger', to: 'b0' }],
    };
    expect(prunePipelineRefs(pipeline, [])).toBe(pipeline);
  });
});
