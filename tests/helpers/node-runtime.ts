import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { PreScriptProcessManager } from '../../src/pre-script-runner.js';
import { createWorkflowRunner } from '../../src/workflow-runner.js';
import { normalizeGroup, normalizePreScript } from '../../src/groups-model.js';
import type {
  Action,
  Group,
  LogEntry,
  PipelineBlock,
  PipelineNodeRef,
  Workflow,
  PreScript,
} from '../../src/domain-types.js';

interface DoneEvent {
  processId: string;
  code: number | null;
  group: Group;
  target: Action | PreScript;
}

class NodeProcessManager
  extends EventEmitter<{
    log: [payload: { id: string; entry: LogEntry }];
    'action:done': [payload: DoneEvent];
  }>
  implements PreScriptProcessManager
{
  readonly started: string[] = [];
  readonly stopped: string[] = [];
  readonly logs: Record<string, string[]> = {};
  readonly states = new Map<string, string>();
  startError: string | null = null;
  checks = new Map<string, boolean | null>();
  readonly external = {
    check: vi.fn((processId: string) =>
      Promise.resolve(
        this.checks.has(processId)
          ? (this.checks.get(processId) ?? null)
          : null,
      ),
    ),
  };
  readonly stop = vi.fn((processId: string) => {
    this.stopped.push(processId);
    const wasLive = this.states.get(processId) === 'running';
    this.states.set(processId, 'stopped');
    if (wasLive && !processId.startsWith('cmd:')) this.finish(processId, 143);
    return Promise.resolve({ ok: true });
  });

  pushLog(id: string, entry: LogEntry): void {
    (this.logs[id] ??= []).push(entry.line);
    this.emit('log', { id, entry });
  }

  getState(processId: string): { status: string } {
    return { status: this.states.get(processId) ?? 'stopped' };
  }

  start(processId: string): { ok: boolean; error?: string } {
    if (this.startError) return { ok: false, error: this.startError };
    this.started.push(processId);
    if (this.states.get(processId) !== 'running')
      this.states.set(processId, 'running');
    return { ok: true };
  }

  print(processId: string, line: string): void {
    this.pushLog(processId, {
      ts: 0,
      stream: 'stdout',
      level: null,
      line,
    });
  }

  exit(processId: string): void {
    this.states.set(processId, 'stopped');
  }

  finish(processId: string, code: number): void {
    this.states.set(processId, 'done');
    this.emit('action:done', {
      processId,
      code,
      group: normalizeGroup({ id: 'g' }),
      target: normalizePreScript({ id: 'x', name: 'x', command: 'x' }),
    });
  }

  narration(): string[] {
    return Object.entries(this.logs)
      .filter(([id]) => id.startsWith('pre-pipeline:'))
      .flatMap(([, lines]) => lines);
  }
}

export function nodeGroup(overrides: Record<string, unknown> = {}): Group {
  return normalizeGroup({
    id: 'g',
    name: 'G',
    path: '/tmp/g',
    preScripts: [{ id: 'S', name: 'S', command: 'true' }],
    actions: [
      { id: 'A', name: 'Desplegar', command: 'deploy' },
      { id: 'B', name: 'Limpiar', command: 'clean' },
    ],
    commands: [
      { id: 'web', name: 'Web', command: 'serve' },
      { id: 'api', name: 'Api', command: 'api' },
    ],
    ...overrides,
  });
}

export function nodeBlock(
  id: string,
  scripts: PipelineNodeRef[],
  requireAll = true,
): PipelineBlock {
  return { id, scripts, x: 0, y: 0, requireAll };
}

export function nodeWorkflow(
  id: string,
  blocks: PipelineBlock[],
  extra: Partial<Workflow> = {},
): Workflow {
  const ids = blocks.map((b) => b.id);
  return {
    id,
    name: id,
    enabled: true,
    hidden: false,
    trigger: { kind: 'manual', confirm: false },
    graph: {
      blocks,
      edges: ids.map((to, i) => ({
        from: i === 0 ? 'trigger' : (ids[i - 1] ?? ''),
        to,
      })),
    },
    ...extra,
  };
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

export function nodeRunner(
  workflows: Workflow[],
  options: { group?: Group; confirm?: boolean } = {},
) {
  const group = options.group ?? nodeGroup();
  const pm = new NodeProcessManager();
  const ports = new Map<string, number[]>();
  const open = new Set<number>();
  const confirmTarget = vi.fn(() => Promise.resolve(options.confirm ?? true));
  const confirmWorkflow = vi.fn(() => Promise.resolve(true));
  const runner = createWorkflowRunner({
    processManager: pm,
    configStore: {
      getGroup: (id) => (id === group.id ? group : null),
      listWorkflows: () => workflows,
      recordWorkflowRun: () => undefined,
    },
    broadcastUpdate: () => undefined,
    onRunState: () => undefined,
    confirmWorkflow,
    confirmTarget,
    portsOf: (pid) => (ports.get(pid) ?? []).map((port) => ({ port })),
    portOpen: (port) => Promise.resolve(open.has(port)),
  });
  const nodes = (workflowId: string) =>
    runner.runState(workflowId)?.scripts ?? [];
  return { pm, runner, ports, open, confirmTarget, confirmWorkflow, nodes };
}
