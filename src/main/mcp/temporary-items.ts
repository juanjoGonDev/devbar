import type { Workflow } from '../../domain-types.js';
import type {
  TemporaryLifetime,
  TemporaryMark,
} from '../../ipc-contract/mcp-api.js';
import { errorMessage } from '../ipc-validators.js';
import { isScriptRef, refGroupId } from '../../pipeline-graph.js';
import type { AuditLog } from './audit-log.js';
import type {
  ConfigChanges,
  ConfigSnapshot,
  UndoSlice,
} from './config-changes.js';
import type { RunEvent } from './runtime.js';
import { handlerError } from './tools/config-apply.js';
import { label } from './tools/tool-kit.js';

/**
 * What an assistant created with `temporary: true`, and when DevBar removes
 * it by itself — the lifetime the assistant chose:
 *
 * - `devbar_closes` (the default): when DevBar quits; after a crash or a
 *   power cut, at the next start.
 * - `session_ends`: when the MCP session that created it closes, or at the
 *   next start when DevBar went first.
 * - `after_run`: when a run of it ends — an action finishing, a command's
 *   process stopping for any reason, a workflow run ending — or `seconds`
 *   later; starting again meanwhile restarts that countdown at the next
 *   end. Never while it runs, never if it never runs, and the stop of
 *   DevBar's own quit is not a run ending.
 * - `after_time`: at a deadline set when it was created. The deadline is
 *   on disk, so one that fell due while DevBar was closed goes at the next
 *   start; one that falls due while it runs is stopped first.
 *
 * The leftovers of a previous run are removed once per launch, MCP on or
 * off: switching MCP off and on again removes nothing. The list is written
 * on every change so a crash never loses it.
 *
 * Removal runs the same handlers delete_* does (a running command or
 * workflow is stopped first) but asks nothing — the user already approved
 * creating it — and is audited with an undo token like any MCP change. An
 * item a workflow that stays still runs (a pre-script, or the group holding
 * it) is kept: it stops being temporary when a non-temporary workflow runs
 * it, and goes with the last temporary one that does otherwise (deferred).
 * One already gone is just forgotten.
 * A temporary group takes everything in it along; when it stays after all,
 * what was to go with it goes on its own. Removals run one after
 * another, so two triggers never remove the same item twice.
 */

export type TemporarySlice = Exclude<UndoSlice, { kind: 'all' }>;

/** When an assistant asked for its item to go (see the top of the file). */
export interface TemporaryRequest {
  until: TemporaryLifetime;
  /** `after_time`: how long until it goes; `after_run`: the delay after a
   *  run ends (none: right away). */
  seconds?: number;
}

export interface TemporaryItem {
  slice: TemporarySlice;
  /** The MCP session that created it. */
  session: string;
  clientId: string;
  clientName: string;
  until: TemporaryLifetime;
  /** `after_run`: how long after a run ends it goes (none: right away). */
  seconds?: number;
  /** When it goes, epoch ms: `after_time`'s deadline, or `after_run`'s
   *  countdown since its last run ended. */
  dueAt?: number;
  /** Its time came while only temporary workflows still ran it: it goes
   *  with the last of them, at any later sweep. */
  deferred?: true;
}

export interface TemporaryItemsDeps {
  /** The list as it is on disk, or null when there is none. */
  load(): string | null;
  save(content: string): void;
  changes: ConfigChanges;
  audit: AuditLog;
  /** The list changed: the windows mark what is temporary. */
  changed(marks: TemporaryMark[]): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** None of these throws: a session closing, a quit or a launch must not
 *  fail on what is temporary. */
export interface TemporaryItems {
  add(item: Omit<TemporaryItem, 'seconds' | 'dueAt'> & TemporaryRequest): void;
  /** What is temporary now, and who created it. */
  list(): TemporaryMark[];
  /** Removes what `session` created to go when it ends, and from then on
   *  what it still adds to go with it. */
  sessionClosed(session: string): Promise<void>;
  /** A command, action or workflow run started or ended. */
  ran(run: RunEvent): void;
  /** Once per launch: removes what a previous run left behind (what went
   *  with DevBar or a session, and what fell due), then keeps the
   *  deadlines. Later calls do nothing. */
  launch(): Promise<void>;
  /** DevBar quits: removes what goes with it (no session outlives it
   *  either). After it no deadline or run end removes anything; only a
   *  session closing during the quit still removes its own items. */
  quit(): Promise<void>;
}

/** The timer wakes up at least this often: a timer stands still while
 *  the computer sleeps, so one set for the deadline itself could fire long
 *  after it. A wake-up with nothing due only re-arms. */
// ponytail: up to a minute late after waking up; upgrade by re-arming on
// powerMonitor's `resume` if that ever matters.
const MAX_TIMER_MS = 60_000;

/** Why it went, for the audit summary. */
const REMOVED: Record<TemporaryLifetime, string> = {
  devbar_closes: 'al cerrarse',
  session_ends: 'al terminar la sesión',
  after_run: 'tras ejecutarse',
  after_time: 'al vencer su plazo',
};

function markOf(item: TemporaryItem): TemporaryMark {
  const { slice, clientName, until, seconds, dueAt, deferred } = item;
  const lifetime = {
    client: clientName,
    until,
    ...(seconds === undefined ? {} : { seconds }),
    ...(dueAt === undefined ? {} : { dueAt }),
    ...(deferred === true ? { deferred } : {}),
  };
  if (slice.kind === 'workflow')
    return { kind: 'workflow', groupId: null, id: slice.id, ...lifetime };
  if (slice.kind === 'group')
    return {
      kind: 'group',
      groupId: slice.groupId,
      id: slice.groupId,
      ...lifetime,
    };
  return {
    kind: slice.kind,
    groupId: slice.groupId,
    id: slice.id,
    ...lifetime,
  };
}

/** The handler delete_* calls for it, and its payload: a group only goes
 *  if no workflow uses it once its services stopped. */
function removal(slice: TemporarySlice): [string, unknown] {
  if (slice.kind === 'workflow')
    return ['workflows:delete', { workflowId: slice.id }];
  if (slice.kind === 'group')
    return ['groups:delete', { groupId: slice.groupId, ifUnused: true }];
  const { groupId, id } = slice;
  if (slice.kind === 'command')
    return ['commands:delete', { groupId, commandId: id }];
  if (slice.kind === 'action')
    return ['actions:delete', { groupId, actionId: id }];
  return ['preScripts:delete', { groupId, scriptId: id }];
}

/** What runs as itself: a command, an action or a workflow. */
function runKey(item: TemporarySlice | RunEvent): string | null {
  if (item.kind === 'workflow') return `workflow:${item.id}`;
  if (item.kind === 'command' || item.kind === 'action')
    return `${item.kind}:${item.groupId}:${item.id}`;
  return null;
}

/** Workflows first, then what lives in groups, then the groups. */
const ORDER: Record<TemporarySlice['kind'], number> = {
  workflow: 0,
  command: 1,
  action: 1,
  prescript: 1,
  group: 2,
};

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;

/** Its lifetime as written; one written before lifetimes existed went
 *  when its session ended, and a deadline that cannot be read is past. */
function lifetimeOf(
  raw: Partial<TemporaryItem>,
): Pick<TemporaryItem, 'until' | 'seconds' | 'dueAt' | 'deferred'> {
  const until =
    typeof raw.until === 'string' && Object.hasOwn(REMOVED, raw.until)
      ? raw.until
      : 'session_ends';
  if (raw.deferred === true) return { until, deferred: true };
  const seconds = positive(raw.seconds);
  const dueAt = positive(raw.dueAt);
  if (until === 'after_time') return { until, dueAt: dueAt ?? 0 };
  if (until !== 'after_run') return { until };
  return {
    until,
    ...(seconds === undefined ? {} : { seconds }),
    ...(dueAt === undefined ? {} : { dueAt }),
  };
}

function parse(content: string | null): TemporaryItem[] {
  try {
    const value: unknown = JSON.parse(content ?? '[]');
    if (!Array.isArray(value)) return [];
    return (value as (Partial<TemporaryItem> | null)[]).flatMap((item) =>
      item &&
      typeof item.session === 'string' &&
      typeof item.slice?.kind === 'string'
        ? [{ ...(item as TemporaryItem), ...lifetimeOf(item) }]
        : [],
    );
  } catch {
    return [];
  }
}

/** Its audit target («Back › Vite»), or null when it no longer exists. */
function targetOf(
  slice: TemporarySlice,
  snapshot: ConfigSnapshot,
): string | null {
  if (slice.kind === 'workflow')
    return snapshot.workflows.find((w) => w.id === slice.id)?.name ?? null;
  const group = snapshot.groups.find((g) => g.id === slice.groupId);
  if (!group || slice.kind === 'group') return group?.name ?? null;
  const items =
    slice.kind === 'command'
      ? group.commands
      : slice.kind === 'action'
        ? group.actions
        : group.preScripts;
  const item = items.find((candidate) => candidate.id === slice.id);
  return item ? label(group.name, item.name) : null;
}

/** Nothing a session or DevBar's own run holds outlives a quit. */
const goesWithDevBar = (item: TemporaryItem): boolean =>
  item.until === 'devbar_closes' || item.until === 'session_ends';

export function createTemporaryItems(deps: TemporaryItemsDeps): TemporaryItems {
  let items = parse(deps.load());
  /** Removes on deadlines only between the launch and the quit. */
  let phase: 'waiting' | 'running' | 'closed' = 'waiting';
  let timer: unknown = null;
  let queue: Promise<void> = Promise.resolve();
  /** What one of these still creates to go with it (a create approved
   *  after the assistant hung up) goes at once. */
  const closedSessions = new Set<string>();
  const isDue = (item: TemporaryItem): boolean =>
    item.dueAt !== undefined && item.dueAt <= deps.now();
  const endsWith =
    (session: string) =>
    (item: TemporaryItem): boolean =>
      item.until === 'session_ends' && item.session === session;

  /** One timer, for the nearest deadline. */
  const arm = (): void => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    if (phase !== 'running') return;
    const next = Math.min(...items.flatMap((item) => item.dueAt ?? []));
    if (!Number.isFinite(next)) return;
    timer = deps.setTimer(
      () => {
        timer = null;
        if (items.some(isDue)) void sweep(isDue).finally(arm);
        else arm();
      },
      Math.min(MAX_TIMER_MS, Math.max(0, next - deps.now())),
    );
  };

  const list = (): TemporaryMark[] => items.map(markOf);
  // A list that cannot be written costs the leftovers' cleanup after a
  // crash, never the session, the quit or the launch: none may throw.
  const persist = (): void => {
    deps.changed(list());
    try {
      deps.save(JSON.stringify(items));
    } catch (failure) {
      console.warn(`[mcp] temporary.json: ${errorMessage(failure)}`);
    }
    arm();
  };

  /** Removes it and audits how that went; false, with nothing audited (its
   *  backup goes unused), when groups:delete kept the group because a
   *  workflow uses it. */
  const remove = async (
    item: TemporaryItem,
    target: string,
  ): Promise<boolean> => {
    const { slice } = item;
    const [channel, payload] = removal(slice);
    let error: string | null;
    let undoToken: string | undefined;
    try {
      undoToken = deps.changes.backup(slice);
      const result = await deps.changes.port.invoke(channel, payload);
      if ((result as { inUse?: unknown } | null)?.inUse === true) return false;
      error = handlerError(result, 'No se pudo borrar');
    } catch (failure) {
      error = errorMessage(failure);
    }
    // An audit that cannot be written (a full disk) must not keep the sweep
    // from updating the list: the item would stay due and be retried at once.
    try {
      deps.audit.record({
        clientId: item.clientId,
        clientName: item.clientName,
        tool: `delete_${slice.kind}`,
        target,
        result: error ? 'error' : 'ok',
        summary: error ?? `temporal: borrado por DevBar ${REMOVED[item.until]}`,
        ...(error || undoToken === undefined
          ? {}
          : {
              undoToken,
              temporary: {
                kind: slice.kind,
                until: item.until,
                backup: undoToken,
                ...(slice.kind === 'workflow'
                  ? {}
                  : { groupId: slice.groupId }),
              },
            }),
      });
    } catch (failure) {
      console.warn(`[mcp] audit.jsonl: ${errorMessage(failure)}`);
    }
    return true;
  };

  const sweepNow = async (
    picks: (item: TemporaryItem) => boolean,
  ): Promise<void> => {
    // A deferred item is looked at again on every sweep.
    const picked = (item: TemporaryItem): boolean =>
      item.deferred === true || picks(item);
    const mine = items.filter(picked);
    if (mine.length === 0) return;
    const ordered = [...mine].sort(
      (a, b) => ORDER[a.slice.kind] - ORDER[b.slice.kind],
    );
    const before = deps.changes.port.snapshot();
    const done = new Set<TemporaryItem>();
    for (const item of ordered) {
      // One started again meanwhile (`after_run`) is no longer due: it stays.
      if (item.slice.kind !== 'workflow' || !picked(item)) continue;
      done.add(item);
      const target = targetOf(item.slice, before);
      if (target !== null) await remove(item, target);
    }
    // Pre-scripts and groups are checked against the workflows really left,
    // one whose removal just failed included.
    const snapshot = deps.changes.port.snapshot();
    const isTemporary = (workflow: Workflow): boolean =>
      items.some(
        (item) =>
          !done.has(item) &&
          item.slice.kind === 'workflow' &&
          item.slice.id === workflow.id,
      );
    const users = (
      from: ConfigSnapshot,
      groupId: string,
      scriptId?: string,
    ): Workflow[] =>
      from.workflows.filter((w) =>
        w.graph.blocks.some((block) =>
          block.scripts.some(
            (ref) =>
              refGroupId(ref) === groupId &&
              (scriptId === undefined ||
                (isScriptRef(ref) && ref.scriptId === scriptId)),
          ),
        ),
      );
    const runners = (
      from: ConfigSnapshot,
      slice: TemporarySlice,
    ): Workflow[] =>
      slice.kind === 'group'
        ? users(from, slice.groupId)
        : slice.kind === 'prescript'
          ? users(from, slice.groupId, slice.id)
          : [];
    const onlyTemporary = (runBy: Workflow[]): boolean =>
      runBy.length > 0 && runBy.every(isTemporary);
    const defer = (item: TemporaryItem): void => {
      item.deferred = true;
      delete item.dueAt;
    };
    const groupsLeaving = new Set(
      mine.flatMap(({ slice }) =>
        slice.kind === 'group' && users(snapshot, slice.groupId).length === 0
          ? slice.groupId
          : [],
      ),
    );
    /** Removes it, or keeps it as the workflows that run it say. */
    const removeOrKeep = async (item: TemporaryItem): Promise<void> => {
      const { slice } = item;
      // Read right before its removal, as an earlier one's awaits may have
      // let a workflow that runs it be saved. No await comes between this
      // check and preScripts:delete's write: invoke calls the handler at
      // once and it writes synchronously. groups:delete stops the group's
      // services first, so it checks the workflows again itself (ifUnused),
      // after those stops and right before its write.
      const now = deps.changes.port.snapshot();
      const runBy = runners(now, slice);
      // Only temporary workflows run it: it goes with the last of them.
      if (onlyTemporary(runBy)) {
        defer(item);
        return;
      }
      done.add(item);
      const target = targetOf(slice, now);
      // A workflow that stays runs it: kept, and no longer temporary.
      if (target === null || runBy.length > 0) return;
      if (await remove(item, target)) return;
      // groups:delete kept it: a workflow saved while its services stopped
      // uses it. Read straight after its answer, with no event in between,
      // the workflows are the ones it saw: decided as the check above is.
      if (onlyTemporary(runners(deps.changes.port.snapshot(), slice))) {
        done.delete(item);
        defer(item);
      }
    };
    const withGroup: TemporaryItem[] = [];
    for (const item of ordered) {
      const { slice } = item;
      if (slice.kind === 'workflow' || !picked(item)) continue;
      // It goes with its group.
      if (slice.kind !== 'group' && groupsLeaving.has(slice.groupId))
        withGroup.push(item);
      else await removeOrKeep(item);
    }
    // A group that stayed after all (a workflow saved meanwhile uses it, or
    // its removal failed) leaves behind what was to go with it: each goes on
    // its own now, if still due. One whose group went is just forgotten.
    for (const item of withGroup) if (picked(item)) await removeOrKeep(item);
    // Gone meanwhile, with its group or by hand: nothing left to remove.
    const after = deps.changes.port.snapshot();
    items = items.filter(
      (item) => !done.has(item) && targetOf(item.slice, after) !== null,
    );
    persist();
  };

  /** Removals run one after another, each picking from the list as it is
   *  then. */
  const sweep = (picked: (item: TemporaryItem) => boolean): Promise<void> => {
    const run = queue.then(() =>
      sweepNow(picked).catch((failure: unknown) => {
        console.warn(
          `[mcp] no se pudieron borrar los temporales: ${errorMessage(failure)}`,
        );
      }),
    );
    queue = run;
    return run;
  };

  return {
    list,
    add: ({ seconds, ...item }) => {
      if (item.until === 'after_time')
        items.push({ ...item, dueAt: deps.now() + (seconds ?? 0) * 1000 });
      else if (item.until === 'after_run' && seconds !== undefined)
        items.push({ ...item, seconds });
      else items.push(item);
      persist();
      if (item.until === 'session_ends' && closedSessions.has(item.session))
        void sweep(endsWith(item.session));
    },
    sessionClosed: (session) => {
      closedSessions.add(session);
      return sweep(endsWith(session));
    },
    ran: (run) => {
      if (phase === 'closed') return;
      const key = runKey(run);
      let touched = false;
      for (const item of items) {
        if (item.until !== 'after_run' || runKey(item.slice) !== key) continue;
        if (!run.running) item.dueAt = deps.now() + (item.seconds ?? 0) * 1000;
        else if (item.dueAt === undefined) continue;
        else delete item.dueAt;
        touched = true;
      }
      if (touched) persist();
    },
    launch: () => {
      if (phase !== 'waiting') return Promise.resolve();
      phase = 'running';
      return sweep((item) => goesWithDevBar(item) || isDue(item)).finally(arm);
    },
    quit: () => {
      phase = 'closed';
      arm();
      return sweep(goesWithDevBar);
    },
  };
}
