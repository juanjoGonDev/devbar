// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  all,
  blk,
  button,
  canvas,
  chip,
  click,
  dropChip,
  editorHarness,
  graph,
  node,
  press,
  query,
  SETUP,
  textOf,
} from './helpers/pipeline-editor.js';
import { startupWorkflow } from './helpers/startup-workflow.js';
import { normalizeGroup } from '../src/groups-model.js';
import { defaultCommandNode } from '../src/pipeline-graph.js';
import type {
  CommandNodeRef,
  Group,
  Pipeline,
  Workflow,
} from '../src/domain-types.js';
import type { WorkflowEntry } from '../src/ipc-contract.js';

const API: CommandNodeRef = {
  ...defaultCommandNode('back', 'api'),
  ready: { on: 'port', port: 3000 },
};
const MIGRATE = {
  kind: 'action',
  groupId: 'back',
  actionId: 'migrate',
} as const;
const CALL_DOCKER = { kind: 'workflow', workflowId: 'docker' } as const;

function kindGroups(mode: 'single' | 'multi' = 'multi'): Group[] {
  return [
    normalizeGroup({
      id: 'back',
      name: 'Back',
      icon: 'server',
      path: '/repos/back',
      mode,
      preScripts: [
        { id: 'setup', name: 'Make setup', command: 'make', args: ['setup'] },
      ],
      actions: [{ id: 'migrate', name: 'Migrar BD', command: 'pnpm migrate' }],
      commands: [
        { id: 'api', name: 'API', command: 'node server.js' },
        { id: 'worker', name: 'Worker', command: 'node worker.js' },
        {
          id: 'db',
          name: 'DB',
          command: 'docker compose up -d',
          lifecycle: {
            persistent: false,
            check: 'docker compose ps -q',
            checkNeedsOutput: true,
            stop: 'docker compose down',
          },
        },
      ],
    }),
  ];
}

function workflow(id: string, name: string, graphOf: Pipeline): Workflow {
  return {
    id,
    name,
    enabled: true,
    hidden: false,
    trigger: { kind: 'manual', confirm: false },
    graph: graphOf,
  };
}

function entry(w: Workflow): WorkflowEntry {
  return {
    workflow: w,
    lastRun: null,
    nextRunAt: null,
    scriptCount: 0,
    running: null,
    hasLog: false,
  };
}

const DOCKER = workflow(
  'docker',
  'Preparar Docker',
  graph(
    [blk('d1', [SETUP], 300, 40), blk('d2', [], 600, 40)].map((b) =>
      b.id === 'd2' ? { ...b, scripts: [MIGRATE] } : b,
    ),
    ['trigger>d1', 'd1>d2'],
  ),
);
const E2E = workflow(
  'e2e',
  'Tests e2e',
  graph(
    [
      {
        id: 'e1',
        scripts: [{ kind: 'workflow', workflowId: 'w-start' }],
        x: 300,
        y: 40,
        requireAll: true,
      },
    ],
    ['trigger>e1'],
  ),
);

function entriesFor(current: Pipeline): () => WorkflowEntry[] {
  return () => [startupWorkflow(current), DOCKER, E2E].map(entry);
}

function mixed(): Pipeline {
  return graph(
    [
      { id: 'a', scripts: [MIGRATE], x: 300, y: 40, requireAll: true },
      { id: 'b', scripts: [API], x: 600, y: 40, requireAll: true },
      { id: 'c', scripts: [CALL_DOCKER], x: 900, y: 40, requireAll: true },
    ],
    ['trigger>a', 'a>b', 'b>c'],
  );
}

function change(target: HTMLInputElement, value?: string): void {
  if (value !== undefined) target.value = value;
  else target.checked = true;
  target.dispatchEvent(new Event('change', { bubbles: true }));
}

function inspectorInput(label: string): HTMLInputElement {
  const found = all('.pl-inspector label').find(
    (candidate) => textOf(candidate) === label,
  );
  const input = found?.querySelector('input');
  if (!input) throw new Error(`the inspector has no "${label}" choice`);
  return input;
}

function labelled(label: string): HTMLInputElement {
  return query<HTMLInputElement>(`.pl-inspector input[aria-label="${label}"]`);
}

describe('renderer/pipeline-editor.ts', () => {
  const { openWith, written } = editorHarness();

  async function openMixed(
    options: {
      mode?: 'single' | 'multi';
      openWorkflow?: (id: string) => void;
    } = {},
  ) {
    const pipeline = mixed();
    return openWith(pipeline, {
      groups: kindGroups(options.mode),
      entries: entriesFor(pipeline),
      ...(options.openWorkflow ? { openWorkflow: options.openWorkflow } : {}),
    });
  }

  describe('the panel', () => {
    it('lists scripts, actions, commands and workflows in their own sections', async () => {
      await openMixed();
      expect(
        all('.pipeline-palette-section-name').map((title) => textOf(title)),
      ).toEqual(['Scripts', 'Acciones', 'Comandos', 'Workflows']);
      expect(chip('Migrar BD').classList.contains('is-placed')).toBe(true);
      expect(chip('Worker').draggable).toBe(true);
    });

    it('disables the current workflow and any whose call would loop, saying why', async () => {
      await openMixed();
      const self = chip('Arranque');
      expect(self.getAttribute('aria-disabled')).toBe('true');
      expect(self.title).toBe('Crearía un bucle: Arranque → Arranque');
      const e2e = chip('Tests e2e');
      expect(e2e.draggable).toBe(false);
      expect(e2e.title).toBe(
        'Crearía un bucle: Arranque → Tests e2e → Arranque',
      );
      expect(chip('Preparar Docker').classList.contains('is-placed')).toBe(
        true,
      );
    });

    it('refuses to drag a workflow that would loop, with a toast', async () => {
      const { toasts, win } = await openMixed();
      dropChip(chip('Tests e2e'), canvas(), 400, 400);
      expect(toasts).toContainEqual({
        message: 'Crearía un bucle: Arranque → Tests e2e → Arranque',
        kind: 'error',
      });
      expect(win.argsFor('saveWorkflow')).toHaveLength(0);
    });

    it('drops a command as a start that waits for a port', async () => {
      const { win } = await openMixed();
      dropChip(chip('Worker'), canvas(), 400, 400);
      const stored = await written(win);
      expect(stored.blocks.at(-1)?.scripts).toEqual([
        defaultCommandNode('back', 'worker'),
      ]);
    });

    it('lists the actions, commands and workflows in the "+" picker too', async () => {
      await openMixed();
      click(query('.pipeline-stub'));
      expect(
        all('.pipeline-picker-section-title').map((title) => textOf(title)),
      ).toEqual(['Scripts', 'Acciones', 'Comandos', 'Workflows']);
      const e2e = all('.pipeline-picker-option').find((option) =>
        option.textContent?.includes('Tests e2e'),
      ) as HTMLButtonElement;
      expect(e2e.disabled).toBe(true);
      expect(e2e.title).toBe(
        'Crearía un bucle: Arranque → Tests e2e → Arranque',
      );
    });
  });

  describe('the nodes', () => {
    it('names each node and says what it runs', async () => {
      await openMixed();
      expect(
        textOf(node('Migrar BD').querySelector('.pipeline-node-meta')),
      ).toBe('Back · acción');
      const api = node('API');
      expect(textOf(api.querySelector('.pipeline-node-meta'))).toBe(
        'Arrancar · listo: :3000',
      );
      expect(textOf(api.querySelector('.pipeline-node-badge'))).toBe(
        'persistente',
      );
      expect(api.getAttribute('aria-label')).toBe(
        'API, comando de Back, Arrancar · listo: :3000',
      );
      expect(
        textOf(node('Preparar Docker').querySelector('.pipeline-node-meta')),
      ).toBe('Workflow · 2 pasos');
      expect(document.querySelector('.pipeline-node.is-broken')).toBeNull();
    });

    it('draws a node whose target is gone as a broken reference', async () => {
      const pipeline = graph(
        [
          {
            id: 'x',
            scripts: [{ kind: 'workflow', workflowId: 'gone' }],
            x: 300,
            y: 40,
            requireAll: true,
          },
        ],
        ['trigger>x'],
      );
      await openWith(pipeline, { groups: kindGroups() });
      expect(node('Referencia rota').classList.contains('is-broken')).toBe(
        true,
      );
    });

    it('opens a called workflow from its node', async () => {
      const openWorkflow = vi.fn();
      await openMixed({ openWorkflow });
      click(node('Preparar Docker'));
      click(button('Abrir workflow'));
      expect(openWorkflow).toHaveBeenCalledWith('docker');
    });
  });

  describe('the command settings', () => {
    it('shows the selected command node’s settings', async () => {
      await openMixed();
      expect(query('.pl-inspector').hidden).toBe(true);
      click(node('API'));
      const inspector = query('.pl-inspector');
      expect(inspector.hidden).toBe(false);
      expect(inspector.getAttribute('aria-label')).toBe('Ajustes de «API»');
      expect(inspectorInput('Arrancar').checked).toBe(true);
      expect(inspectorInput('Escucha el puerto').checked).toBe(true);
      expect(labelled('Puerto').value).toBe('3000');
      expect(labelled('Segundos como máximo').value).toBe('60');
      expect(inspectorInput('Dejar en marcha').checked).toBe(true);
      expect(query('.pl-inspector-warning').hidden).toBe(true);
    });

    it('offers to wait for the check only on a command that has one', async () => {
      await openMixed();
      click(node('API'));
      expect(
        inspectorInput('Su comprobación pasa').closest('label')?.hidden,
      ).toBe(true);
      expect(textOf(query('.pl-inspector-persistent'))).toBe('persistente');
    });

    it('writes a wait for the check of a command that ends but keeps running', async () => {
      const pipeline = graph(
        [
          {
            id: 'a',
            scripts: [defaultCommandNode('back', 'db')],
            x: 300,
            y: 40,
            requireAll: true,
          },
        ],
        ['trigger>a'],
      );
      const { win } = await openWith(pipeline, {
        groups: kindGroups(),
        entries: entriesFor(pipeline),
      });
      expect(textOf(node('DB').querySelector('.pipeline-node-badge'))).toBe(
        'sigue fuera',
      );
      click(node('DB'));
      expect(textOf(query('.pl-inspector-persistent'))).toBe(
        'termina y sigue fuera',
      );
      const check = inspectorInput('Su comprobación pasa');
      expect(check.closest('label')?.hidden).toBe(false);
      change(check);
      const stored = await written(win);
      expect(stored.blocks[0]?.scripts[0]).toMatchObject({
        ready: { on: 'check' },
      });
    });

    it('writes a new operation and keeps the node selected', async () => {
      const { win } = await openMixed();
      click(node('API'));
      change(inspectorInput('Detener'));
      const stored = await written(win);
      expect(stored.blocks[1]?.scripts[0]).toMatchObject({ op: 'stop' });
      expect(node('API').getAttribute('aria-pressed')).toBe('true');
      expect(textOf(node('API').querySelector('.pipeline-node-meta'))).toBe(
        'Detener',
      );
    });

    it('writes the ready condition, the time limit and what to do after', async () => {
      const { win } = await openMixed();
      click(node('API'));
      change(inspectorInput('Aparece en el log'));
      change(labelled('Texto o regex del log'), 'ready in');
      await written(win);
      change(inspectorInput('sin límite'));
      await written(win);
      change(inspectorInput('Detenerlo si lo arrancó este workflow'));
      const stored = await written(win);
      expect(stored.blocks[1]?.scripts[0]).toMatchObject({
        ready: { on: 'log', pattern: 'ready in' },
        readyTimeoutSecs: null,
        afterRun: 'stopIfStartedHere',
      });
    });

    it('refuses an invalid port inline and writes nothing', async () => {
      const { win } = await openMixed();
      click(node('API'));
      change(labelled('Puerto'), '70000');
      expect(textOf(query('.pl-inspector-error'))).toBe(
        'El puerto de «listo» no es válido',
      );
      expect(labelled('Puerto').getAttribute('aria-describedby')).toBe(
        query('.pl-inspector-error').id,
      );
      expect(win.argsFor('saveWorkflow')).toHaveLength(0);
    });

    it('refuses a log pattern that is not a valid regex', async () => {
      await openMixed();
      click(node('API'));
      change(inspectorInput('Aparece en el log'));
      change(labelled('Texto o regex del log'), '(unclosed');
      expect(textOf(query('.pl-inspector-error'))).toBe(
        'El texto de «listo» no es una regex válida',
      );
    });

    it('keeps the saved readiness when a half-edited start becomes a stop', async () => {
      const { win } = await openMixed();
      click(node('API'));
      change(inspectorInput('Aparece en el log'));
      change(inspectorInput('Detener'));
      const stored = await written(win);
      expect(stored.blocks[1]?.scripts[0]).toEqual({ ...API, op: 'stop' });
      expect(textOf(query('.pl-inspector-error'))).toBe('');
    });

    it('warns that a group in single mode stops its other commands', async () => {
      await openMixed({ mode: 'single' });
      click(node('API'));
      const warning = query('.pl-inspector-warning');
      expect(warning.hidden).toBe(false);
      expect(textOf(warning)).toBe(
        'Arrancarlo detendrá los otros comandos de «Back» que estén en marcha',
      );
    });

    it('focuses the settings from the node toolbar', async () => {
      await openMixed();
      click(node('API'));
      click(button('Ajustes del comando'));
      expect(document.activeElement).toBe(inspectorInput('Arrancar'));
    });

    it('picks a readiness from its own field once the user types in it', async () => {
      const { win } = await openMixed();
      click(node('API'));
      const before = inspectorInput('Tras N segundos').checked;
      const seconds = labelled('Segundos');
      seconds.focus();
      expect(inspectorInput('Tras N segundos').checked).toBe(before);
      seconds.value = '12';
      seconds.dispatchEvent(new Event('input', { bubbles: true }));
      expect(inspectorInput('Tras N segundos').checked).toBe(true);
      change(seconds, '12');
      const stored = await written(win);
      expect(stored.blocks[1]?.scripts[0]).toMatchObject({
        ready: { on: 'delay', secs: 12 },
      });
    });

    it('keeps a log text typed before its choice was picked', async () => {
      const { win } = await openMixed();
      click(node('API'));
      const pattern = labelled('Texto o regex del log');
      pattern.value = 'ready';
      pattern.dispatchEvent(new Event('input', { bubbles: true }));
      expect(inspectorInput('Aparece en el log').checked).toBe(true);
      expect(textOf(query('.pl-inspector-error'))).toBe('');
      change(pattern, 'ready');
      const stored = await written(win);
      expect(stored.blocks[1]?.scripts[0]).toMatchObject({
        ready: { on: 'log', pattern: 'ready' },
      });
    });

    it('closes on Escape and gives the focus back to its node', async () => {
      await openMixed();
      click(node('API'));
      click(button('Ajustes del comando'));
      press(inspectorInput('Arrancar'), 'Escape');
      expect(query('.pl-inspector').hidden).toBe(true);
      expect(document.activeElement).toBe(node('API'));
    });
  });
});
