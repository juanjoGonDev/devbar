import { describe, expect, it, vi } from 'vitest';
import { createStartup, type StartupDeps } from '../src/main/startup.js';
import { makeCommand, makeGroup } from './helpers/main-fakes.js';
import type {
  Group,
  LogEntry,
  Pipeline,
  PreStep,
  Workflow,
} from '../src/domain-types.js';
import { fromLegacySteps } from '../src/pipeline-graph.js';
import type { RunResult } from '../src/pre-script-runner.js';

function step(id: string, groupId: string, scriptId: string): PreStep {
  return { id, mode: 'serial', scripts: [{ groupId, scriptId }] };
}

function harness(overrides: Partial<StartupDeps> = {}) {
  const started: string[] = [];
  const origins: string[] = [];
  const toasts: { kind: string; message: string }[] = [];
  const notices: string[] = [];
  const logs: { id: string; entry: LogEntry }[] = [];
  let groups: Group[] = [];
  let pipeline: Pipeline = { blocks: [], edges: [] };
  let startupEnabled = true;
  const startupWorkflow = (): Workflow => ({
    id: 'w-start',
    name: 'Arranque',
    enabled: startupEnabled,
    hidden: false,
    trigger: { kind: 'startup' },
    graph: pipeline,
  });
  let runResult: RunResult = { ok: true, runId: 1 };
  const resolvable: { resolve: (result: RunResult) => void }[] = [];
  const deps: StartupDeps = {
    processManager: {
      resolveTarget: (id) =>
        id === 'cmd:g1:web'
          ? { kind: 'command', target: { command: 'pnpm dev', confirm: false } }
          : null,
      start: (id, origin) => {
        started.push(id);
        origins.push(origin.via);
        return { ok: true };
      },
      pushLog: (id, entry) => logs.push({ id, entry }),
    },
    configStore: {
      getGlobalSettings: () => ({ resumeWindow: '4h' }),
      listGroups: () => groups,
      listWorkflows: () => [startupWorkflow()],
    },
    workflowRunner: {
      run: () => Promise.resolve(runResult),
      current: () => null,
      runState: () => null,
    },
    consumeSnapshot: () => ({
      resume: [],
      actions: [],
      workflows: [],
      reason: 'kill',
    }),
    broadcastToast: (kind, message) => toasts.push({ kind, message }),
    showCompletionNotification: (_title, body) => notices.push(body),
    wasOpenedAtLogin: () => true,
    forceLogin: false,
    ...overrides,
  };
  return {
    startup: createStartup(deps),
    started,
    origins,
    toasts,
    notices,
    logs,
    resolvable,
    setGroups: (next: Group[]) => {
      groups = next;
    },
    /** The old ordered steps, chained from the trigger. */
    setSteps: (next: PreStep[]) => {
      pipeline = fromLegacySteps(next);
    },
    setPipeline: (next: Pipeline) => {
      pipeline = next;
    },
    setRunResult: (next: RunResult) => {
      runResult = next;
    },
    setStartupEnabled: (next: boolean) => {
      startupEnabled = next;
    },
  };
}

const autoGroup = (id: string, overrides: Partial<Group> = {}): Group =>
  makeGroup({
    id,
    commands: [makeCommand({ id: 'web', autoStart: true })],
    ...overrides,
  });

describe('src/main/startup.ts', () => {
  describe('resumeSavedServices', () => {
    it('reads the snapshot within the window the user set', () => {
      const windows: string[] = [];
      const h = harness({
        consumeSnapshot: (_gate, window) => {
          windows.push(window);
          return { resume: [], actions: [], workflows: [], reason: 'none' };
        },
      });
      h.startup.resumeSavedServices();
      expect(windows).toEqual(['4h']);
    });

    it('does nothing when the snapshot is empty', () => {
      const h = harness();
      h.startup.resumeSavedServices();
      expect(h.started).toEqual([]);
      expect(h.toasts).toEqual([]);
    });

    it('restarts what the snapshot says was running', () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['cmd:g1:web'],
          actions: [],
          workflows: [],
          reason: 'update',
        }),
      });
      h.startup.resumeSavedServices();
      expect(h.started).toEqual(['cmd:g1:web']);
      expect(h.origins).toEqual(['startup']);
      expect(h.toasts).toEqual([
        { kind: 'ok', message: 'Restaurado: 1 servicio' },
      ]);
      log.mockRestore();
    });

    it('reports a partial restore when a start fails', () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['a', 'b'],
          actions: [],
          workflows: [],
          reason: 'kill',
        }),
        processManager: {
          resolveTarget: () => null,
          start: (id) => (id === 'a' ? { ok: true } : { ok: false }),
          pushLog: () => undefined,
        },
      });
      h.startup.resumeSavedServices();
      expect(h.toasts[0]).toEqual({
        kind: 'error',
        message: 'Restaurados 1 de 2 servicios',
      });
      expect(warn).toHaveBeenCalled();
      log.mockRestore();
      warn.mockRestore();
    });

    it('counts each kind apart in a partial restore', () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['a', 'b'],
          actions: ['c'],
          workflows: [],
          reason: 'kill',
        }),
        processManager: {
          resolveTarget: () => null,
          start: (id) => (id === 'b' ? { ok: false } : { ok: true }),
          pushLog: () => undefined,
        },
      });
      h.startup.resumeSavedServices();
      expect(h.toasts[0]).toEqual({
        kind: 'error',
        message: 'Restaurados 1 de 2 servicios y 1 de 1 acción',
      });
      log.mockRestore();
      warn.mockRestore();
    });

    it('re-runs the actions and workflows that were running', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const runs: string[] = [];
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['cmd:g1:web'],
          actions: ['act:g1:build'],
          workflows: ['wf1'],
          reason: 'fresh',
        }),
        workflowRunner: {
          run: (id, cause) => {
            runs.push(`${id}:${cause}`);
            return Promise.resolve({ ok: true, runId: 1 });
          },
          current: () => null,
          runState: () => null,
        },
      });
      h.startup.resumeSavedServices();
      expect(h.started).toEqual(['cmd:g1:web', 'act:g1:build']);
      expect(runs).toEqual(['wf1:startup']);
      // Services and actions at once; the workflow once its run settles.
      expect(h.toasts).toEqual([
        { kind: 'ok', message: 'Restaurados: 1 servicio y 1 acción' },
      ]);
      await vi.waitFor(() =>
        expect(h.toasts).toEqual([
          { kind: 'ok', message: 'Restaurados: 1 servicio y 1 acción' },
          { kind: 'ok', message: 'Relanzado: 1 workflow' },
        ]),
      );
      log.mockRestore();
    });

    it('reports the services without waiting for a long workflow run', () => {
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['cmd:g1:web'],
          actions: [],
          workflows: ['wf1'],
          reason: 'fresh',
        }),
        workflowRunner: {
          run: () => new Promise(() => undefined), // still running
          current: () => null,
          runState: () => null,
        },
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      h.startup.resumeSavedServices();
      expect(h.toasts).toEqual([
        { kind: 'ok', message: 'Restaurado: 1 servicio' },
      ]);
      log.mockRestore();
    });

    it('counts a resumed workflow only once its run succeeded', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const h = harness({
        consumeSnapshot: () => ({
          resume: ['cmd:g1:web'],
          actions: [],
          workflows: ['wf1'],
          reason: 'fresh',
        }),
        workflowRunner: {
          run: () => Promise.resolve({ ok: false, error: 'boom' }),
          current: () => null,
          runState: () => null,
        },
      });
      h.startup.resumeSavedServices();
      await vi.waitFor(() =>
        expect(h.toasts).toEqual([
          { kind: 'ok', message: 'Restaurado: 1 servicio' },
          { kind: 'error', message: 'Relanzados 0 de 1 workflow' },
        ]),
      );
      expect(warn).toHaveBeenCalledWith('[resume] wf1: boom');
      log.mockRestore();
      warn.mockRestore();
    });

    it('resumes an action or workflow only when nothing would ask first', () => {
      const seen: string[] = [];
      const gated: Workflow = {
        id: 'wf-gated',
        name: 'Gated',
        enabled: true,
        hidden: false,
        trigger: { kind: 'manual', confirm: true },
        graph: { blocks: [], edges: [] },
      };
      const plain: Workflow = {
        ...gated,
        id: 'wf-plain',
        trigger: { kind: 'manual', confirm: false },
      };
      const h = harness({
        configStore: {
          getGlobalSettings: () => ({ resumeWindow: '10m' }),
          listGroups: () => [],
          listWorkflows: () => [gated, plain],
        },
        consumeSnapshot: (canResume) => {
          for (const [id, kind] of [
            ['act:g1:a', 'action'],
            ['act:g1:gated', 'action'],
            ['wf-gated', 'workflow'],
            ['wf-plain', 'workflow'],
            ['wf-gone', 'workflow'],
          ] as const)
            if (canResume(id, kind)) seen.push(id);
          return { resume: [], actions: [], workflows: [], reason: 'kill' };
        },
        processManager: {
          resolveTarget: (id) =>
            id === 'act:g1:gated'
              ? { kind: 'action', target: { command: 'x', confirm: true } }
              : { kind: 'action', target: { command: 'pnpm build' } },
          start: () => ({ ok: true }),
          pushLog: () => undefined,
        },
      });
      h.startup.resumeSavedServices();
      expect(seen).toEqual(['act:g1:a', 'wf-plain']);
    });

    it('never resumes an action, a blank command or a confirm-gated one', () => {
      const seen: string[] = [];
      const h = harness({
        consumeSnapshot: (canResume) => {
          for (const id of [
            'act:g1:a',
            'cmd:g1:blank',
            'cmd:g1:gated',
            'cmd:g1:web',
          ])
            if (canResume(id, 'service')) seen.push(id);
          return { resume: [], actions: [], workflows: [], reason: 'kill' };
        },
        processManager: {
          resolveTarget: (id) =>
            id === 'act:g1:a'
              ? { kind: 'action', target: { command: 'x' } }
              : id === 'cmd:g1:blank'
                ? { kind: 'command', target: { command: '  ' } }
                : id === 'cmd:g1:gated'
                  ? { kind: 'command', target: { command: 'x', confirm: true } }
                  : { kind: 'command', target: { command: 'pnpm dev' } },
          start: () => ({ ok: true }),
          pushLog: () => undefined,
        },
      });
      h.startup.resumeSavedServices();
      expect(seen).toEqual(['cmd:g1:web']);
    });
  });

  describe('startGroupAutoStartCommands', () => {
    it('starts every flagged command of a multi-mode group', () => {
      const h = harness();
      h.startup.startGroupAutoStartCommands(
        makeGroup({
          commands: [
            makeCommand({ id: 'a', autoStart: true }),
            makeCommand({ id: 'b', autoStart: true }),
            makeCommand({ id: 'c' }),
          ],
        }),
      );
      expect(h.started).toEqual(['cmd:g1:a', 'cmd:g1:b']);
    });

    it('starts only the first in a single-mode group', () => {
      const h = harness();
      h.startup.startGroupAutoStartCommands(
        makeGroup({
          mode: 'single',
          commands: [
            makeCommand({ id: 'a', autoStart: true }),
            makeCommand({ id: 'b', autoStart: true }),
          ],
        }),
      );
      expect(h.started).toEqual(['cmd:g1:a']);
    });

    it('swallows a failed start so the rest still come up', () => {
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const h = harness({
        processManager: {
          resolveTarget: () => null,
          start: (id) => {
            if (id === 'cmd:g1:a') throw new Error('spawn failed');
            return { ok: true };
          },
          pushLog: () => undefined,
        },
      });
      h.startup.startGroupAutoStartCommands(
        makeGroup({
          commands: [
            makeCommand({ id: 'a', autoStart: true }),
            makeCommand({ id: 'b', autoStart: true }),
          ],
        }),
      );
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });

  describe('autoStartAllMarkedCommands', () => {
    it('starts every eligible group at once when the pipeline must not run', async () => {
      const h = harness({ wasOpenedAtLogin: () => false });
      h.setGroups([autoGroup('g1'), autoGroup('g2')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      await h.startup.autoStartAllMarkedCommands();
      expect(h.started).toEqual(['cmd:g1:web', 'cmd:g2:web']);
    });

    it('honours DEVBAR_FORCE_LOGIN even when the OS says otherwise', async () => {
      const h = harness({ wasOpenedAtLogin: () => false, forceLogin: true });
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      await h.startup.autoStartAllMarkedCommands();
      // The group waits for the pipeline, so nothing starts up front.
      expect(h.started).toEqual([]);
    });

    it('releases a group with no scripts immediately', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1'), autoGroup('g2')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      await h.startup.autoStartAllMarkedCommands();
      expect(h.started).toContain('cmd:g2:web');
    });

    it('releases a non-waiting group as its own block completes', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      const run = h.startup.autoStartAllMarkedCommands();
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 's1',
      });
      await run;
      expect(h.started).toEqual(['cmd:g1:web']);
    });

    it('waits for every block of a group on different branches, and starts it once', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      const ref = (scriptId: string) => ({ groupId: 'g1', scriptId });
      h.setPipeline({
        blocks: [
          { id: 'a', scripts: [ref('vpn')], x: 0, y: 0, requireAll: true },
          { id: 'b', scripts: [ref('db')], x: 0, y: 0, requireAll: true },
          {
            id: 'c',
            scripts: [{ groupId: 'g9', scriptId: 'x' }],
            x: 0,
            y: 0,
            requireAll: true,
          },
        ],
        edges: [
          { from: 'trigger', to: 'a' },
          { from: 'trigger', to: 'b' },
          { from: 'b', to: 'c' },
        ],
      });
      const run = h.startup.autoStartAllMarkedCommands();
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 'a',
      });
      expect(h.started).toEqual([]);
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 'b',
      });
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 'c',
      });
      await run;
      expect(h.started).toEqual(['cmd:g1:web']);
    });

    it('starts every eligible group at once when the startup workflow is off', async () => {
      const h = harness();
      h.setStartupEnabled(false);
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      await h.startup.autoStartAllMarkedCommands();
      expect(h.started).toEqual(['cmd:g1:web']);
    });

    it('ignores block completions of any other workflow', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      const run = h.startup.autoStartAllMarkedCommands();
      h.startup.onWorkflowBlockComplete({ workflowId: 'other', blockId: 's1' });
      await run;
      expect(h.started).toEqual([]);
    });

    it('ignores block completions outside a boot run', () => {
      const h = harness();
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 's1',
      });
      expect(h.started).toEqual([]);
    });

    it('names the groups withheld by a pipeline failure', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      h.setRunResult({
        ok: false,
        error: 'vpn failed',
        aggregatorId: 'pre-pipeline:1',
      });
      await h.startup.autoStartAllMarkedCommands();
      expect(h.logs[0]?.id).toBe('pre-pipeline:1');
      expect(h.toasts[0]?.kind).toBe('error');
      expect(h.notices).toHaveLength(1);
    });

    it('reports a cancellation without an aggregator log when there is none', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      h.setRunResult({ ok: false, error: 'cancelled', cancelled: true });
      await h.startup.autoStartAllMarkedCommands();
      expect(h.logs).toEqual([]);
      expect(h.toasts).toHaveLength(1);
    });

    it('counts the blocks a resumed run finished before the boot release existed', async () => {
      let finish = (): void => undefined;
      const inFlight = new Promise<RunResult>((resolve) => {
        finish = () => resolve({ ok: true, runId: 1 });
      });
      const h = harness({
        workflowRunner: {
          run: () => Promise.resolve({ ok: false, error: 'already_running' }),
          current: () => inFlight,
          runState: () => ({ runId: 1, status: 'running' }),
        },
      });
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      // The resumed run's block ends inside the 300 ms before boot work.
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 's1',
        runId: 1,
      });
      const boot = h.startup.autoStartAllMarkedCommands();
      await Promise.resolve();
      expect(h.started).toEqual(['cmd:g1:web']);
      finish();
      await boot;
      expect(h.started).toEqual(['cmd:g1:web']);
    });

    it('ignores early completions of a run other than the one adopted', async () => {
      // Run 1 finished early; run 2 (a manual one) is in flight at boot.
      const inFlight = new Promise<RunResult>(() => undefined);
      const h = harness({
        workflowRunner: {
          run: () => Promise.resolve({ ok: false, error: 'already_running' }),
          current: () => inFlight,
          runState: () => ({ runId: 2, status: 'running' }),
        },
      });
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 's1',
        runId: 1,
      });
      void h.startup.autoStartAllMarkedCommands();
      await Promise.resolve();
      expect(h.started).toEqual([]);
    });

    it('ignores early completions when no run is left to adopt', async () => {
      // The resumed run finished before boot: `current()` only knows the
      // fresh run that `run()` starts.
      let fresh: Promise<RunResult> | null = null;
      const h = harness({
        workflowRunner: {
          run: () => {
            fresh = Promise.resolve({ ok: true, runId: 2 });
            return fresh;
          },
          current: () => fresh,
          runState: () => null,
        },
      });
      h.setGroups([autoGroup('g1', { waitForPipeline: false })]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      h.startup.onWorkflowBlockComplete({
        workflowId: 'w-start',
        blockId: 's1',
      });
      const boot = h.startup.autoStartAllMarkedCommands();
      await Promise.resolve();
      expect(h.started).toEqual([]);
      await boot;
    });

    it('adopts the result of a manual run that was already in flight', async () => {
      const h = harness({
        workflowRunner: {
          run: () => Promise.resolve({ ok: false, error: 'already_running' }),
          current: () =>
            Promise.resolve({
              ok: false,
              error: 'boom',
              aggregatorId: 'pre-pipeline:9',
            }),
          runState: () => null,
        },
      });
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      await h.startup.autoStartAllMarkedCommands();
      expect(h.logs[0]?.id).toBe('pre-pipeline:9');
    });
  });

  describe('shouldShowGenericFailureToast', () => {
    it('shows the generic toast outside a boot run', () => {
      const h = harness();
      expect(h.startup.shouldShowGenericFailureToast()).toBe(true);
    });

    it('stays quiet during a boot run that withholds groups', async () => {
      const h = harness();
      h.setGroups([autoGroup('g1')]);
      h.setSteps([step('s1', 'g1', 'vpn')]);
      let seen: boolean | null = null;
      const run = h.startup.autoStartAllMarkedCommands();
      seen = h.startup.shouldShowGenericFailureToast();
      await run;
      expect(seen).toBe(false);
    });
  });
});
