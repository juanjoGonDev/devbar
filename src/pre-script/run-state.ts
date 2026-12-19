import { USER_ORIGIN, type RunOrigin } from '../run-origin.js';
/**
 * One workflow run's state, and the pure steps over it: a fresh run of a
 * graph, the statuses a settled script or block reads as, the snapshot sent
 * to the renderers, how the run ended, and the retry plan that carries the
 * successful blocks of the last run over. Split out of
 * src/pre-script-runner.ts, which keeps the scheduling and the processes.
 */
import type {
  Pipeline,
  PipelineNodeRef,
  WorkflowRunResult,
} from '../domain-types.js';
import type {
  WorkflowBlockRunState,
  WorkflowNodeStatus,
  WorkflowRunState,
  WorkflowScriptRunState,
} from '../ipc-contract.js';
import type { WorkflowNodeRunFields } from '../ipc-contract/workflows-api.js';
import { makeAggregatorId } from '../compound-id.js';
import {
  PIPELINE_TRIGGER,
  descendants,
  isCommandRef,
  pipelineRefKey,
  runnableBlocks,
  runnableScriptCount,
  runsOnlyScripts,
  type BlockRunStatus,
} from '../pipeline-graph.js';
import { formatStepCount } from '../pipeline-labels.js';
import type { OneResult, RunHandle } from './run-one.js';

/** One run's whole mutable state: scheduling and what it reports. */
export interface LiveRun {
  pipeline: Pipeline;
  handle: RunHandle;
  /** The scheduler's view (src/pipeline-graph.ts semantics). */
  internal: Map<string, BlockRunStatus>;
  blocks: Map<string, WorkflowBlockRunState>;
  scripts: Map<string, WorkflowScriptRunState>;
  status: WorkflowRunState['status'];
  startedAt: number;
  finishedAt: number | null;
  /** `Bloque 2/5` — how the aggregator log names a block. */
  labelOf: (blockId: string) => string;
  chain: readonly string[];
  aborts: Map<string, () => void>;
  stopAtEnd: Set<string>;
}

const SETTLED_OK: readonly WorkflowNodeStatus[] = ['success', 'warning'];

export function snapshotOf(run: LiveRun, workflowId: string): WorkflowRunState {
  return {
    workflowId,
    runId: run.handle.runId,
    aggregatorId: run.handle.aggregatorId,
    status: run.status,
    blocks: [...run.blocks.values()].map((b) => ({ ...b })),
    scripts: [...run.scripts.values()].map((s) => ({ ...s })),
    doneScripts: run.handle.doneScripts,
    totalScripts: run.handle.totalScripts,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export function setScript(
  run: LiveRun,
  ref: PipelineNodeRef,
  patch: Partial<WorkflowNodeRunFields>,
): void {
  const key = pipelineRefKey(ref);
  const current = run.scripts.get(key);
  if (current) run.scripts.set(key, { ...current, ...patch });
}
export function setBlock(
  run: LiveRun,
  blockId: string,
  patch: Partial<WorkflowBlockRunState>,
): void {
  const current = run.blocks.get(blockId);
  if (current) run.blocks.set(blockId, { ...current, ...patch });
}

/** How one settled script reads, given why it settled. */
export function scriptStatusOf(
  result: OneResult,
  aborted: boolean,
  cancelled: boolean,
): WorkflowNodeStatus {
  if (result.ok) return result.warned ? 'warning' : 'success';
  if (aborted || cancelled || result.cancelled) return 'cancelled';
  return 'error';
}

/** A fresh run of `pipeline`: every runnable block waiting. */
export function freshRun(
  pipeline: Pipeline,
  runId: number,
  origin: RunOrigin = USER_ORIGIN,
  chain: readonly string[] = [],
): LiveRun {
  const order = runnableBlocks(pipeline);
  const runnable = new Set(order);
  const blocks = new Map<string, WorkflowBlockRunState>();
  const scripts = new Map<string, WorkflowScriptRunState>();
  for (const block of pipeline.blocks) {
    const status: WorkflowNodeStatus = runnable.has(block.id)
      ? 'waiting'
      : 'idle';
    blocks.set(block.id, {
      blockId: block.id,
      status,
      startedAt: null,
      finishedAt: null,
    });
    for (const ref of block.scripts)
      scripts.set(pipelineRefKey(ref), {
        ...ref,
        blockId: block.id,
        status,
        startedAt: null,
        finishedAt: null,
        exitCode: null,
      });
  }
  return {
    pipeline,
    handle: {
      runId,
      aggregatorId: makeAggregatorId(runId),
      cancelled: false,
      childPids: new Set(),
      doneScripts: 0,
      totalScripts: runnableScriptCount(pipeline),
      status: 'running',
      _timedOutScripts: new Set(),
      origin,
    },
    // A block the run never reaches is never pending: `readyBlocks` only
    // looks at runnable ones anyway.
    internal: new Map(),
    blocks,
    scripts,
    status: 'running',
    startedAt: Date.now(),
    finishedAt: null,
    // `Bloque 2/5`: the aggregator narrates the workflow, never one script
    // (that goes to the script's own buffer), so blocks go by their place
    // in the run's topological order.
    labelOf: (id) => `Bloque ${order.indexOf(id) + 1}/${order.length}`,
    chain,
    aborts: new Map(),
    stopAtEnd: new Set(),
  };
}

/** How the whole run ended, from the final statuses. */
export function resultOf(run: LiveRun): WorkflowRunResult {
  if (run.handle.cancelled) return 'cancelled';
  const blockStatuses = [...run.blocks.values()].map((b) => b.status);
  if (blockStatuses.includes('error')) return 'error';
  if (blockStatuses.includes('cancelled')) return 'cancelled';
  const warned =
    blockStatuses.includes('warning') ||
    [...run.scripts.values()].some(
      (s) => s.status === 'warning' || s.status === 'error',
    );
  return warned ? 'warning' : 'success';
}

export function runStartLine(
  run: LiveRun,
  title: string,
  isRetry: boolean,
): string {
  const { totalScripts, doneScripts } = run.handle;
  const onlyScripts = runsOnlyScripts(run.pipeline);
  return isRetry
    ? `── ${title}: reintento (${formatStepCount(totalScripts - doneScripts, onlyScripts)}) ──`
    : `── ${title} iniciado (${formatStepCount(totalScripts, onlyScripts)}) ──`;
}

/** Scripts that failed inside a block that failed because of them. */
export function failedScriptCount(run: LiveRun): number {
  const failedBlocks = new Set(
    [...run.blocks.values()]
      .filter((b) => b.status === 'error')
      .map((b) => b.blockId),
  );
  return [...run.scripts.values()].filter(
    (s) => s.status === 'error' && failedBlocks.has(s.blockId),
  ).length;
}

function startsCommandStoppedAtEnd(ref: PipelineNodeRef): boolean {
  return (
    isCommandRef(ref) &&
    ref.op !== 'stop' &&
    ref.afterRun === 'stopIfStartedHere'
  );
}

function ancestorsToRestart(
  pipeline: Pipeline,
  blockId: string,
  settledOk: (id: string) => boolean,
): string[] {
  const ancestors = pipeline.blocks.filter(
    (block) =>
      settledOk(block.id) && descendants(pipeline, block.id).includes(blockId),
  );
  const starters = ancestors
    .filter((block) => block.scripts.some(startsCommandStoppedAtEnd))
    .map((block) => block.id);
  const downstream = new Set(
    starters.flatMap((id) => descendants(pipeline, id)),
  );
  return ancestors
    .map((block) => block.id)
    .filter((id) => starters.includes(id) || downstream.has(id));
}

/**
 * The next run of a retry from `blockId`: that block and every descendant
 * that did not succeed last time run again, and so does every successful
 * ancestor that starts a command stopped at the end of the run (plus the
 * blocks between it and `blockId`), since that run already stopped it; every
 * other block keeps its last status and is never started. Its scripts' output stays in their shared
 * `pre:<g>:<s>` buffers in main, which hold the latest execution of each
 * script and can be replaced by another workflow's run of it. A reason string
 * when it cannot be retried: an unknown block, or one whose sources did not
 * all succeed.
 */
export function planRetry(
  last: LiveRun,
  pipeline: Pipeline,
  blockId: string,
  nextRunId: () => number,
  chain: readonly string[] = [],
): LiveRun | 'unknown_block' | 'not_ready' {
  if (!pipeline.blocks.some((b) => b.id === blockId)) return 'unknown_block';
  const settledOk = (id: string): boolean =>
    SETTLED_OK.includes(last.blocks.get(id)?.status ?? 'idle');
  const ready = pipeline.edges
    .filter((edge) => edge.to === blockId)
    .every((edge) => edge.from === PIPELINE_TRIGGER || settledOk(edge.from));
  if (!ready) return 'not_ready';
  const rerun = new Set([
    blockId,
    ...descendants(pipeline, blockId).filter((id) => !settledOk(id)),
    ...ancestorsToRestart(pipeline, blockId, settledOk),
  ]);
  const next = freshRun(pipeline, nextRunId(), USER_ORIGIN, chain);
  const runnable = new Set(runnableBlocks(pipeline));
  for (const block of pipeline.blocks) {
    if (rerun.has(block.id) || !runnable.has(block.id)) continue;
    // Kept as it was: the scheduler must never start it again.
    const kept = last.blocks.get(block.id);
    next.internal.set(block.id, settledOk(block.id) ? 'done' : 'skipped');
    if (kept) next.blocks.set(block.id, { ...kept });
    for (const ref of block.scripts) {
      const key = pipelineRefKey(ref);
      const keptScript = last.scripts.get(key);
      if (keptScript) next.scripts.set(key, { ...keptScript });
      next.handle.doneScripts += 1;
    }
  }
  return next;
}
