/**
 * Switching what the window is looking at.
 *
 * Three scopes — one service, one group merged, everything merged — and one
 * way in for all of them, so the level pin, the buffer reset and the sidebar
 * highlight behave identically no matter which control was pressed.
 *
 * Every switch takes a load ticket before it asks main for a snapshot: a
 * second switch started meanwhile wins, and the first one's answer is dropped
 * on arrival instead of being appended to a buffer it no longer owns.
 */
import { buffer } from './buffer.js';
import { logsParams } from './params.js';
import {
  EDGE_CHUNK,
  flashEntry,
  resetBuffer,
  setLevelFilter,
  trimMemory,
} from './pane.js';
import {
  applyTargetSnapshot,
  resetSilenceScope,
  setSilencePopover,
} from './silence-popover.js';
import { renderHeaderRunState } from './header.js';
import {
  awaitSnapshot,
  beginLoad,
  dropUnknownSources,
  endLoad,
} from './stream.js';
import { dropPendingQueue, keepQueuedAfter } from './status.js';
import { dispatchLive } from './live.js';
import { unfoldGroup } from './sidebar-fold.js';
import { clearFindQuery, filterBy } from './find.js';
import { muteErrEl, muteWarnEl, sideTreeEl } from './elements.js';
import { scopeHooks, view, type Scope } from './view.js';
import type { LogsSnapshot, SilenceLevel } from '../../src/ipc-contract.js';

/** Open any scope, optionally pinned to the levels the caller cares about. */
export async function openScope(
  scope: Scope,
  levels: readonly SilenceLevel[] = [],
): Promise<void> {
  setLevelFilter(levels);
  if (scope.kind === 'single') await selectLog(scope.processId);
  else await selectMergedLog(scope.kind === 'group' ? scope.groupId : null);
}

/**
 * Jump from a merged row into that service's own view, landing on the same
 * line. The timestamp is the handle: it survives the switch, the row does not.
 */
export async function jumpToLine(srcId: string, ts: number): Promise<void> {
  await openScope({ kind: 'single', processId: srcId }, [...view.levelFilter]);
  // Search the BUFFER, not the DOM: after the switch the line is almost
  // certainly outside the drawn window, so the window is moved to it.
  const entryIndex = buffer.entries.findIndex((entry) => entry.ts === ts);
  if (entryIndex < 0) return;
  dispatchLive({ type: 'leftTail' });
  flashEntry(entryIndex);
}

/**
 * Merge several services into one stream: a whole group, or every group when
 * `groupId` is null (the generic telemetry view). Each row is tagged with its
 * source, so a mixed feed stays readable without splitting the window.
 * Selecting an individual service afterwards drops back to single mode.
 */
async function selectMergedLog(groupId: string | null): Promise<void> {
  const reload = showsMerged(groupId);
  view.processId = null;
  // Route this scope's lines from the start, not from its first snapshot: a
  // failed load replays what it held, and the live lines keep coming. Until a
  // snapshot names the services, an unknown one is looked up rather than
  // dropped — and the previous scope's map would let its services in. A
  // reload keeps the map: it is this scope's already. So are the lines a
  // source lookup still holds, which its load takes over.
  if (!reload) {
    view.groupSources = new Map();
    dropUnknownSources(); // held lines belong to the old scope
  }
  resetSilenceScope(); // a draft and its marks belong to the previous log
  scopeHooks.shown();
  view.mergedIsAll = groupId === null;
  view.mergedGroupId = groupId;
  resetBuffer([]);
  dropPendingQueue();
  view.currentTarget = null;
  view.currentGroupId = null;
  view.currentCommandId = null;
  setSilencePopover(false); // silencing is per-service; it has no meaning here

  view.memoryCap = view.globalRetention; // merged snapshots are capped globally
  const token = beginLoad(reload);
  const res = await awaitSnapshot(window.api.getMergedLogs(groupId), token);
  if (!token()) return; // a newer load won the race, and owns the queue
  view.groupSources = new Map(res.sources.map((s) => [s.id, s]));
  view.displayName = groupId ? 'todos' : '';
  view.groupName = res.groupName;
  renderHeaderRunState();
  scopeHooks.shown();

  resetBuffer([...res.lines]);
  endLoad((id) => res.seqs[id] ?? 0);
  markMergedInSidebar(groupId);
}

/**
 * Whether the merged scope of `groupId` (null: everything) is the one on
 * screen — set the moment its load began, so a load still in flight counts.
 * Opening it again is a reload, not a switch.
 */
function showsMerged(groupId: string | null): boolean {
  return (
    view.processId === null &&
    view.mergedGroupId === groupId &&
    view.mergedIsAll === (groupId === null)
  );
}

function markMergedInSidebar(groupId: string | null): void {
  for (const row of Array.from(
    sideTreeEl.querySelectorAll<HTMLElement>('.side-item'),
  ))
    row.classList.remove('active');
  for (const summary of Array.from(
    sideTreeEl.querySelectorAll<HTMLElement>('.side-group'),
  ))
    summary.classList.toggle('viewing', summary.dataset.groupId === groupId);
  sideTreeEl
    .querySelector<HTMLElement>('.side-all')
    ?.classList.toggle('active', view.mergedIsAll);
  if (groupId !== null && !logsParams.isDetached)
    revealInSidebar(
      sideTreeEl.querySelector<HTMLElement>(
        `.side-group[data-group-id="${CSS.escape(groupId)}"] > summary`,
      ),
    );
}

/**
 * Scroll the sidebar so what the window just opened is on screen — a link
 * from the tray, a workflow or a notification may target a service far down
 * the tree, or inside a group the user left folded. The group header goes
 * first so it shows too whenever both fit; the row goes last so it always
 * does. `nearest` leaves a row that is already visible exactly where it is.
 */
function revealInSidebar(target: HTMLElement | null): void {
  if (!target) return;
  const group = target.closest('details');
  const header = group?.querySelector(':scope > summary');
  // Behind «+ N parados» the row has no box either: open the fold first.
  if (group && target.classList.contains('folded')) unfoldGroup(group);
  // A service inside a folded group has no box to scroll to; a group header
  // opened as a whole scope is visible folded, so it stays as the user left it.
  if (header && header !== target) {
    if (group && !group.open) group.open = true;
    header.scrollIntoView({ block: 'nearest' });
  }
  target.scrollIntoView({ block: 'nearest' });
}

export async function selectLog(
  id: string,
  filter?: string,
  level?: SilenceLevel,
): Promise<void> {
  const reload = view.processId === id; // set as its load began: in flight counts
  view.processId = id;
  view.groupSources = null;
  view.mergedGroupId = null;
  dropUnknownSources(); // held lines belong to the old scope
  resetSilenceScope(); // a draft and its marks belong to the previous log
  scopeHooks.shown();
  view.mergedIsAll = false;
  for (const summary of Array.from(
    sideTreeEl.querySelectorAll<HTMLElement>('.side-group'),
  ))
    summary.classList.remove('viewing');
  sideTreeEl
    .querySelector<HTMLElement>('.side-all')
    ?.classList.remove('active');
  resetBuffer([]);
  dropPendingQueue();
  view.currentTarget = null;
  view.currentGroupId = null;
  view.currentCommandId = null;
  muteWarnEl.checked = false;
  muteErrEl.checked = false;
  if (filter) filterBy(filter);
  else if (filter !== undefined || level)
    // A severity entry point (tray counter) pins the level chip but sent no
    // filter: a stale text filter from the previous view would hide the very
    // entries the counter represents.
    clearFindQuery();
  // A counter-button entry point (tray, in-window nav) pins the level chip;
  // a plain log switch keeps whatever the user has on screen.
  if (level) setLevelFilter([level]);

  // getLogs also points main's live stream at this buffer, atomically. A
  // reload takes over what a load of this same service still holds.
  const token = beginLoad(reload);
  const res = await awaitSnapshot(window.api.getLogs(id), token);
  if (!token()) return; // a newer load won the race, and owns the queue
  view.memoryCap = res.logLimit; // whatever main kept for it, not what config says now
  view.watchedStartedAt = res.commandState.startedAt;

  const target = res.target;
  if (target && target.group && target.target) {
    applyTargetSnapshot(target);
    view.displayName = target.target.name || id;
    view.groupName = target.group.name;
    if (target.kind === 'command') {
      view.currentGroupId = target.group.id;
      view.currentCommandId = target.target.id;
    }
  } else {
    view.displayName = id;
    view.groupName = '';
  }

  resetBuffer([...res.lines]);
  endLoad(() => res.seq);
  if (!logsParams.isDetached) {
    for (const row of Array.from(
      sideTreeEl.querySelectorAll<HTMLElement>('.side-item'),
    )) {
      row.classList.toggle('active', row.dataset.id === id);
    }
    revealInSidebar(
      sideTreeEl.querySelector<HTMLElement>(
        `.side-item[data-id="${CSS.escape(id)}"]`,
      ),
    );
  }
  renderHeaderRunState();
  scopeHooks.shown();
}

/**
 * Follow the watched process across a restart and across a retention change.
 * Both leave the viewer holding lines main has already dropped — offering them
 * to the filter and to copy — and neither announces itself as anything more
 * than a state change.
 */
export function syncWatched(): void {
  if (!view.processId) return;
  const item = view.sideData
    .flatMap((group) => group.items)
    .find((candidate) => candidate.id === view.processId);
  if (!item) return;
  if (item.startedAt !== view.watchedStartedAt && item.startedAt !== null) {
    void reloadWatched(); // a new run: the previous one's lines are gone
    return;
  }
  if (item.logLimit === view.memoryCap) return;
  view.memoryCap = item.logLimit;
  if (buffer.entries.length > view.memoryCap + EDGE_CHUNK) trimMemory();
}

/**
 * Replace the buffer with main's, for when ours describes a run that ended.
 * It reloads the service on screen, so it takes over what a load of it still
 * holds: lines of the run that ended included, which the new snapshot covers
 * — start() empties main's buffer, but its seq keeps counting past them.
 */
async function reloadWatched(): Promise<void> {
  const id = view.processId;
  if (!id) return;
  const token = beginLoad(true);
  let res: LogsSnapshot;
  try {
    res = await awaitSnapshot(window.api.getLogs(id), token);
  } catch {
    return; // nothing to adopt; what it held went back to the live path
  }
  // The view may have moved on, and a reload must not outlive its target.
  if (!token() || view.processId !== id) return;
  view.watchedStartedAt = res.commandState.startedAt;
  view.memoryCap = res.logLimit;
  // Everything the queue holds at or below this is in the snapshot already:
  // the finished run's lines, and the '▶ start' of the new one. What arrived
  // after main read the buffer is genuinely ours to keep.
  keepQueuedAfter(() => res.seq); // held from before the reload began
  resetBuffer([...res.lines]);
  endLoad(() => res.seq); // arrived while it was in flight
  scopeHooks.shown();
}
