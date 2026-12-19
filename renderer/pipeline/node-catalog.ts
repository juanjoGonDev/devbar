import type { IconName } from '../icon.js';
import {
  defaultCommandNode,
  describeWorkflowCycle,
  isActionRef,
  isCommandRef,
  isWorkflowRef,
  pipelineRefKey,
  workflowCallCycle,
} from '../../src/pipeline-graph.js';
import type {
  Group,
  Pipeline,
  PipelineNodeRef,
  PreScript,
  Workflow,
} from '../../src/domain-types.js';

export type NodeKind = 'script' | 'action' | 'command' | 'workflow';

export const KIND_LABEL: Record<NodeKind, string> = {
  script: 'Script',
  action: 'Acción',
  command: 'Comando',
  workflow: 'Workflow',
};

export const KIND_ICON: Record<NodeKind, IconName> = {
  script: 'scroll-text',
  action: 'zap',
  command: 'terminal',
  workflow: 'workflow',
};

const SECTION_TITLE: Record<NodeKind, string> = {
  script: 'Scripts',
  action: 'Acciones',
  command: 'Comandos',
  workflow: 'Workflows',
};

export const BROKEN_NAME = 'Referencia rota';

export function nodeKind(ref: PipelineNodeRef): NodeKind {
  if (isActionRef(ref)) return 'action';
  if (isCommandRef(ref)) return 'command';
  if (isWorkflowRef(ref)) return 'workflow';
  return 'script';
}

export interface ResolvedNode {
  kind: NodeKind;
  name: string;
  group: Group | null;
  script: PreScript | null;
  workflow: Workflow | null;
}

export interface NodeSources {
  groups: readonly Group[];
  workflows: readonly Workflow[];
}

function nodeCount(graph: Pipeline): number {
  return graph.blocks.reduce((n, block) => n + block.scripts.length, 0);
}

export function stepCountText(count: number): string {
  return `${count} paso${count === 1 ? '' : 's'}`;
}

export function workflowSteps(workflow: Workflow): string {
  return stepCountText(nodeCount(workflow.graph));
}

export function resolveNode(
  ref: PipelineNodeRef,
  sources: NodeSources,
): ResolvedNode | null {
  const kind = nodeKind(ref);
  if (isWorkflowRef(ref)) {
    const workflow = sources.workflows.find((w) => w.id === ref.workflowId);
    return workflow
      ? { kind, name: workflow.name, group: null, script: null, workflow }
      : null;
  }
  const group = sources.groups.find((g) => g.id === ref.groupId);
  if (!group) return null;
  const base = { kind, group, script: null, workflow: null };
  if (isActionRef(ref)) {
    const action = group.actions.find((a) => a.id === ref.actionId);
    return action ? { ...base, name: action.name } : null;
  }
  if (isCommandRef(ref)) {
    const command = group.commands.find((c) => c.id === ref.commandId);
    return command ? { ...base, name: command.name } : null;
  }
  const script = group.preScripts.find((s) => s.id === ref.scriptId);
  return script ? { ...base, name: script.name, script } : null;
}

export interface CatalogItem {
  key: string;
  ref: PipelineNodeRef;
  name: string;
  group: Group | null;
  blocked: string | null;
}

interface CatalogBucket {
  group: Group | null;
  items: CatalogItem[];
}

export interface CatalogSection {
  kind: NodeKind;
  title: string;
  buckets: CatalogBucket[];
}

export interface CatalogContext extends NodeSources {
  currentId: string | null;
  currentGraph: Pipeline;
}

function withCurrent(context: CatalogContext): Workflow[] {
  return context.workflows.map((w) =>
    w.id === context.currentId ? { ...w, graph: context.currentGraph } : w,
  );
}

export function loopReason(
  context: CatalogContext,
  calleeId: string,
): string | null {
  if (context.currentId === null) return null;
  const list = withCurrent(context);
  const cycle = workflowCallCycle(list, context.currentId, calleeId);
  return cycle
    ? `Crearía un bucle: ${describeWorkflowCycle(cycle, list)}`
    : null;
}

function item(
  ref: PipelineNodeRef,
  name: string,
  group: Group | null,
  blocked: string | null = null,
): CatalogItem {
  return { key: pipelineRefKey(ref), ref, name, group, blocked };
}

function groupBuckets(
  groups: readonly Group[],
  items: (group: Group) => CatalogItem[],
): CatalogBucket[] {
  return groups
    .map((group) => ({ group, items: items(group) }))
    .filter((bucket) => bucket.items.length > 0);
}

export function nodeCatalog(context: CatalogContext): CatalogSection[] {
  const { groups } = context;
  const sections: CatalogSection[] = [
    {
      kind: 'script',
      title: SECTION_TITLE.script,
      buckets: groupBuckets(groups, (group) =>
        group.preScripts.map((s) =>
          item({ groupId: group.id, scriptId: s.id }, s.name, group),
        ),
      ),
    },
    {
      kind: 'action',
      title: SECTION_TITLE.action,
      buckets: groupBuckets(groups, (group) =>
        group.actions.map((a) =>
          item(
            { kind: 'action', groupId: group.id, actionId: a.id },
            a.name,
            group,
          ),
        ),
      ),
    },
    {
      kind: 'command',
      title: SECTION_TITLE.command,
      buckets: groupBuckets(groups, (group) =>
        group.commands.map((c) =>
          item(defaultCommandNode(group.id, c.id), c.name, group),
        ),
      ),
    },
  ];
  const workflows = context.workflows.map((w) =>
    item(
      { kind: 'workflow', workflowId: w.id },
      w.name,
      null,
      loopReason(context, w.id),
    ),
  );
  sections.push({
    kind: 'workflow',
    title: SECTION_TITLE.workflow,
    buckets: workflows.length > 0 ? [{ group: null, items: workflows }] : [],
  });
  return sections.filter((section) => section.buckets.length > 0);
}

export function filterCatalog(
  sections: readonly CatalogSection[],
  query: string,
): CatalogSection[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...sections];
  return sections
    .map((section) => ({
      ...section,
      buckets: section.buckets
        .map((bucket) => ({
          ...bucket,
          items: bucket.items.filter((entry) =>
            entry.name.toLocaleLowerCase().includes(needle),
          ),
        }))
        .filter((bucket) => bucket.items.length > 0),
    }))
    .filter((section) => section.buckets.length > 0);
}

export function catalogItems(
  sections: readonly CatalogSection[],
): CatalogItem[] {
  return sections.flatMap((section) =>
    section.buckets.flatMap((bucket) => bucket.items),
  );
}

export function findPlacedRef(
  pipeline: Pipeline,
  key: string | undefined,
): PipelineNodeRef | null {
  if (!key) return null;
  for (const block of pipeline.blocks)
    for (const ref of block.scripts)
      if (pipelineRefKey(ref) === key) return ref;
  return null;
}

export function replaceRef(
  pipeline: Pipeline,
  key: string,
  next: PipelineNodeRef,
): Pipeline {
  return {
    ...pipeline,
    blocks: pipeline.blocks.map((block) =>
      block.scripts.some((ref) => pipelineRefKey(ref) === key)
        ? {
            ...block,
            scripts: block.scripts.map((ref) =>
              pipelineRefKey(ref) === key ? next : ref,
            ),
          }
        : block,
    ),
  };
}
