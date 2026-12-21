import { createCommandInspector } from './command-inspector.js';
import { LOCKED_TIP } from './toolbars.js';
import {
  BROKEN_NAME,
  catalogItems,
  findPlacedRef,
  replaceRef,
  loopReason,
  nodeCatalog,
  resolveNode,
  type CatalogContext,
  type CatalogSection,
  type ResolvedNode,
} from './node-catalog.js';
import {
  isCommandRef,
  isWorkflowRef,
  pipelineRefKey,
  placedRefKeys,
} from '../../src/pipeline-graph.js';
import type {
  Group,
  Pipeline,
  PipelineNodeRef,
  Workflow,
} from '../../src/domain-types.js';
import type { WorkflowEntry } from '../../src/ipc-contract.js';
import type { PipelineSync } from './sync.js';

export interface EditorNodesDeps {
  sync: PipelineSync;
  entries(): readonly WorkflowEntry[];
  editor: {
    getGroups(): readonly Group[];
    showToast(message: string, kind?: string): void;
  };
}

export interface EditorNodes {
  resolve: (ref: PipelineNodeRef) => ResolvedNode | null;
  nameOf: (ref: PipelineNodeRef) => string;
  catalog: () => CatalogSection[];
  admits: (ref: PipelineNodeRef) => boolean;
  refFor: (key: string) => PipelineNodeRef | null;
  canAdd: () => boolean;
}

export function createEditorNodes(deps: EditorNodesDeps): EditorNodes {
  const { sync } = deps;

  function workflows(): readonly Workflow[] {
    const listed = deps.entries();
    return listed.length > 0 ? listed.map((e) => e.workflow) : sync.workflows();
  }

  function context(): CatalogContext {
    return {
      groups: deps.editor.getGroups(),
      workflows: workflows(),
      currentId: sync.workflow()?.id ?? null,
      currentGraph: sync.get(),
    };
  }

  const catalog = (): CatalogSection[] => nodeCatalog(context());
  const resolve = (ref: PipelineNodeRef): ResolvedNode | null =>
    resolveNode(ref, {
      groups: deps.editor.getGroups(),
      workflows: workflows(),
    });

  return {
    resolve,
    nameOf: (ref) => resolve(ref)?.name ?? BROKEN_NAME,
    catalog,
    admits: (ref) => {
      if (!isWorkflowRef(ref)) return true;
      const reason = loopReason(context(), ref.workflowId);
      if (reason) deps.editor.showToast(reason, 'error');
      return reason === null;
    },
    refFor: (key) =>
      catalogItems(catalog()).find((item) => item.key === key)?.ref ?? null,
    canAdd: () => {
      const placed = placedRefKeys(sync.get());
      const all = catalogItems(catalog());
      return (
        all.length === 0 ||
        all.some((item) => item.blocked === null && !placed.has(item.key))
      );
    },
  };
}

export interface EditorInspectorDeps {
  root: HTMLElement;
  sync: PipelineSync;
  locked: () => boolean;
  resolve: (ref: PipelineNodeRef) => ResolvedNode | null;
  selected: () => string | null;
  select: (key: string | null) => void;
  render: () => void;
  focusNode: (key: string) => void;
}

export function createEditorInspector(deps: EditorInspectorDeps) {
  const { sync } = deps;
  const inspector = createCommandInspector({
    onClose: () => {
      const key = deps.selected();
      deps.select(null);
      deps.render();
      if (key) deps.focusNode(key);
    },
    onChange: (previousKey, next) => {
      if (deps.locked()) return LOCKED_TIP;
      const nextKey = pipelineRefKey(next);
      if (nextKey !== previousKey && placedRefKeys(sync.get()).has(nextKey))
        return 'Ese paso de este comando ya está en el workflow';
      deps.select(nextKey);
      sync.apply(replaceRef(sync.get(), previousKey, next));
      return null;
    },
  });
  deps.root.append(inspector.element);
  return {
    paint: (pipeline: Pipeline): void => {
      const ref = findPlacedRef(pipeline, deps.selected() ?? undefined);
      const resolved = ref ? deps.resolve(ref) : null;
      inspector.show(
        ref && isCommandRef(ref) && resolved
          ? {
              ref,
              name: resolved.name,
              group: resolved.group,
              locked: deps.locked(),
            }
          : null,
      );
      deps.root.classList.toggle('has-inspector', !inspector.element.hidden);
    },
    focus: (): void => inspector.focus(),
    isOpen: (): boolean => !inspector.element.hidden,
  };
}
