/**
 * The workflow list's rules, as pure functions over `Workflow[]`:
 * - lenient reads of what the store holds (`normalizeWorkflows`),
 * - strict validation of what a renderer or a backup sends
 *   (`validateWorkflow`), with user-facing (Spanish) reasons,
 * - the single-startup invariant (`makeStartup`), the migration from the old
 *   single pipeline (`workflowsFromPipeline`) and ref pruning.
 *
 * Invariants: at most ONE workflow has the `startup` trigger; within one
 * workflow a node appears at most once (the graph's own rule, see
 * src/pipeline-graph.ts), though it may appear in several workflows; and no
 * chain of workflows running workflows loops back on itself.
 */
import type {
  Group,
  Pipeline,
  PipelineNodeRef,
  Workflow,
  WorkflowSchedule,
  WorkflowTrigger,
} from './domain-types.js';
import {
  describeWorkflowCycle,
  findWorkflowCycle,
  isWorkflowRef,
  normalizePipeline,
  pruneRefs,
  validatePipeline,
} from './pipeline-graph.js';
import { prunePipelineRefs } from './groups/pipeline-ops.js';
import {
  normalizeScheduleInterval,
  normalizeScheduleRule,
} from './groups/normalize.js';

/** What the migrated single pipeline is called. */
export const STARTUP_WORKFLOW_NAME = 'Arranque';
const DEFAULT_NAME = 'Workflow';

type Raw = Record<string, unknown>;

function record(value: unknown): Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Raw)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function newWorkflowId(): string {
  return globalThis.crypto.randomUUID();
}

/** The manual trigger a demoted startup workflow (or a bad one) becomes. */
function manualTrigger(): WorkflowTrigger {
  return { kind: 'manual', confirm: false };
}

/**
 * The workflow's own `hidden`, else the old «Mostrar en la barra» flag it (or
 * a legacy manual trigger) carried, turned around. The old phone flag is
 * dropped: the one flag now covers the tray and the phone.
 */
function readHidden(raw: Raw): boolean {
  if (typeof raw.hidden === 'boolean') return raw.hidden;
  const legacy = raw.showInTray ?? record(raw.trigger).showInTray;
  return typeof legacy === 'boolean' ? !legacy : false;
}

function normalizeSchedule(value: unknown): WorkflowSchedule {
  const raw = record(value);
  return {
    rules: Array.isArray(raw.rules) ? raw.rules.map(normalizeScheduleRule) : [],
    interval: normalizeScheduleInterval(raw.interval),
  };
}

type TriggerKind = WorkflowTrigger['kind'];
const TRIGGER_KINDS: readonly TriggerKind[] = ['startup', 'schedule', 'manual'];

function triggerKind(value: unknown): TriggerKind | null {
  const kind = record(value).kind;
  return TRIGGER_KINDS.find((candidate) => candidate === kind) ?? null;
}

/** Lenient: an unknown trigger reads as manual. */
function normalizeTrigger(value: unknown): WorkflowTrigger {
  const raw = record(value);
  switch (triggerKind(value)) {
    case 'startup':
      return { kind: 'startup' };
    case 'schedule':
      return { kind: 'schedule', schedule: normalizeSchedule(raw.schedule) };
    case 'manual':
      return { kind: 'manual', confirm: raw.confirm === true };
    default:
      return manualTrigger();
  }
}

function normalizeOne(value: unknown, id: string): Workflow {
  const raw = record(value);
  const trigger = normalizeTrigger(raw.trigger);
  return {
    id,
    name: text(raw.name) || DEFAULT_NAME,
    enabled: raw.enabled !== false,
    hidden: readHidden(raw),
    trigger,
    graph: normalizePipeline(raw.graph),
  };
}

/** Whether `to` is reachable from `from` in `calls`. */
function reaches(
  calls: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  to: string,
): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(calls.get(id) ?? []));
  }
  return false;
}

/**
 * Drops, in list order, every workflow node that points at no workflow of
 * the list or closes a loop with the ones kept so far, so whatever the file
 * says no chain of workflows can loop. A block it empties is bridged out
 * like any pruned ref.
 */
function withoutLoops(workflows: readonly Workflow[]): Workflow[] {
  const ids = new Set(workflows.map((w) => w.id));
  const calls = new Map<string, Set<string>>(
    workflows.map((w) => [w.id, new Set<string>()]),
  );
  return workflows.map((workflow) => {
    const own = calls.get(workflow.id) ?? new Set<string>();
    const dropped = new Set<string>();
    for (const ref of workflow.graph.blocks.flatMap((b) => b.scripts)) {
      if (!isWorkflowRef(ref)) continue;
      const callee = ref.workflowId;
      if (!ids.has(callee) || reaches(calls, callee, workflow.id))
        dropped.add(callee);
      else own.add(callee);
    }
    if (dropped.size === 0) return workflow;
    const graph = pruneRefs(
      workflow.graph,
      (ref) => !isWorkflowRef(ref) || !dropped.has(ref.workflowId),
    );
    return { ...workflow, graph };
  });
}

/**
 * Lenient read of the stored list: a repeated or missing id is re-minted,
 * every startup workflow after the first becomes manual (keeping its flags),
 * so the single-startup invariant holds whatever the file says, and a
 * workflow node that would loop is dropped.
 */
export function normalizeWorkflows(
  value: unknown,
  newId: () => string = newWorkflowId,
): Workflow[] {
  if (!Array.isArray(value)) return [];
  return withoutLoops(readList(value, newId));
}

function readList(value: readonly unknown[], newId: () => string): Workflow[] {
  const used = new Set<string>();
  let startupSeen = false;
  return value.map((candidate) => {
    let id = text(record(candidate).id);
    while (!id || used.has(id)) id = newId();
    used.add(id);
    const workflow = normalizeOne(candidate, id);
    if (workflow.trigger.kind !== 'startup') return workflow;
    if (!startupSeen) {
      startupSeen = true;
      return workflow;
    }
    return { ...workflow, trigger: manualTrigger() };
  });
}

export function startupWorkflow(
  workflows: readonly Workflow[],
): Workflow | null {
  return workflows.find((w) => w.trigger.kind === 'startup') ?? null;
}

/**
 * Moves the startup trigger to `workflowId`. The workflow that had it becomes
 * manual and keeps its own `hidden`.
 */
export function makeStartup(
  workflows: readonly Workflow[],
  workflowId: string,
): Workflow[] {
  if (!workflows.some((w) => w.id === workflowId)) return [...workflows];
  return workflows.map((w) => {
    if (w.id === workflowId) return { ...w, trigger: { kind: 'startup' } };
    if (w.trigger.kind === 'startup') return { ...w, trigger: manualTrigger() };
    return w;
  });
}

export function createWorkflow(
  name: string,
  trigger: WorkflowTrigger,
  newId: () => string = newWorkflowId,
): Workflow {
  const normalized = normalizeTrigger(trigger);
  return {
    id: newId(),
    name: text(name) || DEFAULT_NAME,
    enabled: true,
    hidden: false,
    trigger: normalized,
    graph: { blocks: [], edges: [] },
  };
}

/**
 * The migration from the single global pipeline: it becomes the startup
 * workflow «Arranque», armed when the old «Auto al arrancar» was on. An empty
 * pipeline migrates to no workflow at all.
 */
export function workflowsFromPipeline(
  pipeline: Pipeline,
  enabled: boolean,
  newId: () => string = newWorkflowId,
): Workflow[] {
  if (pipeline.blocks.length === 0) return [];
  return [
    {
      id: newId(),
      name: STARTUP_WORKFLOW_NAME,
      enabled,
      hidden: false,
      trigger: { kind: 'startup' },
      graph: pipeline,
    },
  ];
}

export type WorkflowValidation =
  { ok: true; workflow: Workflow } | { ok: false; error: string };

/**
 * Strict read of one workflow a renderer (or a backup) sends. `others` is the
 * list it is joining — the stored one for a save — and is only consulted for
 * the single-startup rule; an entry with the same id is the workflow itself.
 * `resolves` says whether a ref points at a script that exists.
 */
export function validateWorkflow(
  value: unknown,
  options: {
    others: readonly Workflow[];
    resolves?: (ref: PipelineNodeRef) => boolean;
    /** Whether a workflow node's target exists; unchecked when absent. */
    workflowExists?: (id: string) => boolean;
    newId?: () => string;
  },
): WorkflowValidation {
  const raw = record(value);
  const name = text(raw.name);
  if (!name) return { ok: false, error: 'El workflow necesita un nombre' };
  if (!triggerKind(raw.trigger))
    return { ok: false, error: 'Disparador desconocido' };
  const id = text(raw.id) || (options.newId ?? newWorkflowId)();
  const trigger = normalizeTrigger(raw.trigger);
  if (
    trigger.kind === 'startup' &&
    options.others.some((w) => w.id !== id && w.trigger.kind === 'startup')
  )
    return { ok: false, error: 'Ya hay un workflow de arranque' };
  const graph = validatePipeline(
    raw.graph,
    options.resolves ? { resolves: options.resolves } : {},
  );
  if (!graph.ok) return graph;
  const missing = graph.pipeline.blocks
    .flatMap((block) => block.scripts)
    .find(
      (ref) =>
        isWorkflowRef(ref) &&
        options.workflowExists?.(ref.workflowId) === false,
    );
  if (missing)
    return { ok: false, error: 'Un bloque referencia un workflow inexistente' };
  const cycle = findWorkflowCycle(options.others, {
    id,
    graph: graph.pipeline,
  });
  if (cycle)
    return {
      ok: false,
      error: `Crearía un bucle: ${describeWorkflowCycle(cycle, [...options.others, { id, name }])}`,
    };
  return {
    ok: true,
    workflow: {
      id,
      name,
      enabled: raw.enabled !== false,
      hidden: readHidden(raw),
      trigger,
      graph: graph.pipeline,
    },
  };
}

/**
 * `prunePipelineRefs` over every workflow's graph, then the workflow nodes
 * that point at a workflow no longer in the list or would loop (run on each
 * persist).
 */
export function pruneWorkflowRefs(
  workflows: readonly Workflow[],
  groups: readonly Group[],
): Workflow[] {
  return withoutLoops(
    workflows.map((w) => {
      const graph = prunePipelineRefs(w.graph, groups);
      return graph === w.graph ? w : { ...w, graph };
    }),
  );
}
