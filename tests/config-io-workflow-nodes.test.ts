import { describe, expect, it } from 'vitest';
import {
  serializeConfig,
  validateImportedConfig,
  type ImportValidation,
} from '../src/config-io.js';
import type { PipelineNodeRef, Workflow } from '../src/domain-types.js';
import { defaultCommandNode } from '../src/pipeline-graph.js';
import {
  makeAction,
  makeCommand,
  makeGroup,
  makePreScript,
} from './helpers/main-fakes.js';

function errorOf(result: ImportValidation): string {
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.error;
}

const groups = [
  makeGroup({
    id: 'g1',
    name: 'API',
    commands: [makeCommand({ id: 'c1', name: 'web' })],
    actions: [makeAction({ id: 'a1', name: 'install' })],
    preScripts: [makePreScript({ id: 's1', name: 'vpn' })],
  }),
];

function flow(id: string, nodes: PipelineNodeRef[]): Workflow {
  return {
    id,
    name: `Flujo ${id}`,
    enabled: true,
    hidden: false,
    trigger: { kind: 'manual', confirm: false },
    graph: {
      blocks: nodes.map((ref, index) => ({
        id: `b${index}`,
        scripts: [ref],
        x: index * 240,
        y: 120,
        requireAll: true,
      })),
      edges: nodes.map((_ref, index) => ({
        from: index === 0 ? 'trigger' : `b${index - 1}`,
        to: `b${index}`,
      })),
    },
  };
}

const call = (workflowId: string): PipelineNodeRef => ({
  kind: 'workflow',
  workflowId,
});

const payload = (workflows: Workflow[]) => ({
  version: 4,
  groups,
  workflows,
  globalSettings: {},
});

describe('src/config-io.ts — workflow nodes of every kind', () => {
  it('exports and imports every kind of node exactly', () => {
    const workflows = [
      flow('caller', [call('worker')]),
      flow('worker', [
        { groupId: 'g1', scriptId: 's1' },
        { kind: 'action', groupId: 'g1', actionId: 'a1' },
        {
          kind: 'command',
          groupId: 'g1',
          commandId: 'c1',
          op: 'start',
          ready: { on: 'log', pattern: 'listening on \\d+' },
          readyTimeoutSecs: null,
          afterRun: 'stopIfStartedHere',
        },
        {
          kind: 'command',
          groupId: 'g1',
          commandId: 'c1',
          op: 'stop',
          ready: { on: 'delay', secs: 5 },
          readyTimeoutSecs: 30,
          afterRun: 'keep',
        },
      ]),
    ];
    const exported = serializeConfig(
      { version: 4, groups, workflows },
      '1.0.0',
    );

    const result = validateImportedConfig(JSON.parse(JSON.stringify(exported)));

    expect(result.ok).toBe(true);
    expect(result.ok && result.payload.workflows).toEqual(workflows);
  });

  it('imports a diamond of workflows calling each other without a loop', () => {
    const workflows = [
      flow('top', [call('left'), call('right')]),
      flow('left', [call('bottom')]),
      flow('right', [call('bottom')]),
      flow('bottom', [{ kind: 'action', groupId: 'g1', actionId: 'a1' }]),
    ];

    const result = validateImportedConfig(payload(workflows));

    expect(result.ok && result.payload.workflows).toEqual(workflows);
  });

  it.each<[string, Workflow[], string]>([
    [
      'two workflows that call each other',
      [flow('a', [call('b')]), flow('b', [call('a')])],
      'Workflow #1: Crearía un bucle: Flujo b → Flujo a → Flujo b',
    ],
    [
      'a workflow that calls itself',
      [flow('a', [call('a')])],
      'Workflow #0: Crearía un bucle: Flujo a → Flujo a',
    ],
    [
      'a call to a workflow the payload does not carry',
      [flow('a', [call('ghost')])],
      'Workflow #0: Un bloque referencia un workflow inexistente',
    ],
    [
      'an action the payload does not define',
      [flow('a', [{ kind: 'action', groupId: 'g1', actionId: 'ghost' }])],
      'Workflow #0: Un bloque referencia un grupo o script inexistente',
    ],
    [
      'a command of a group the payload does not define',
      [flow('a', [defaultCommandNode('ghost', 'c1')])],
      'Workflow #0: Un bloque referencia un grupo o script inexistente',
    ],
  ])('refuses %s', (_what, workflows, error) => {
    expect(errorOf(validateImportedConfig(payload(workflows)))).toBe(error);
  });
});
