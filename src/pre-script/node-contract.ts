import type {
  Action,
  Command,
  CommandAfterRun,
  Group,
  LogEntry,
  Pipeline,
  PreScript,
} from '../domain-types.js';
import type { RunOrigin } from '../run-origin.js';

export interface ConfigStoreLike {
  getGroup(groupId: string): Group | null;
  /** The graph this runner runs: its own workflow's. */
  getPipeline(): Pipeline;
}

export interface PreScriptProcessManager {
  pushLog(id: string, entry: LogEntry): void;
  on(
    event: 'log',
    listener: (payload: { id: string; entry: LogEntry }) => void,
  ): unknown;
  on(
    event: 'action:done',
    listener: (payload: {
      processId: string;
      code: number | null;
      group: Group;
      target: Action | PreScript;
    }) => void,
  ): unknown;
  removeListener(
    event: 'log',
    listener: (payload: { id: string; entry: LogEntry }) => void,
  ): unknown;
  removeListener(
    event: 'action:done',
    listener: (payload: {
      processId: string;
      code: number | null;
      group: Group;
      target: Action | PreScript;
    }) => void,
  ): unknown;
  start(
    processId: string,
    origin?: RunOrigin,
  ): { ok: boolean; error?: string | undefined };
  stop(
    processId: string,
    signal?: AbortSignal,
    origin?: RunOrigin,
  ): Promise<{
    ok: boolean;
    error?: string | undefined;
    cancelled?: boolean | undefined;
  }>;
  /** Tells a script already running — e.g. for another workflow — apart. */
  getState?(processId: string): { status: string };
  /** Empties a script's buffer: a start that failed did not. */
  clearLogs?(processId: string): unknown;
  readonly external?: { check(processId: string): Promise<boolean | null> };
}

type RunnerStatus = 'running' | 'done' | 'error' | 'idle';

export interface RunHandle {
  runId: number;
  aggregatorId: string;
  cancelled: boolean;
  childPids: Set<string>;
  /** Scripts settled so far — finished, failed or skipped. */
  doneScripts: number;
  /** Scripts this run will try: those of its runnable blocks. */
  totalScripts: number;
  status: RunnerStatus;
  _timedOutScripts: Set<string>;
  origin: RunOrigin;
}

export interface OneResult {
  ok: boolean;
  code: number | null;
  error?: string | undefined;
  cancelled?: boolean;
  skipped?: boolean;
  /** A clean exit whose output matched the group's warn pattern. */
  warned?: boolean;
  /** Why it was turned away before it started, as its own log says it. */
  reason?: string;
}

/** Writes one narration line into a log buffer (`pushSysLog` in the runner). */
export type PushSysLog = (
  bufferId: string,
  line: string,
  level?: 'warn' | 'error' | null,
) => void;

export interface RunOneDeps {
  processManager: PreScriptProcessManager;
  configStore: ConfigStoreLike;
  /** Pipeline-level narration: the run itself, never one script. */
  pushAggregatorLog: PushSysLog;
  /**
   * Narration ABOUT one script goes into that script's OWN buffer, so the
   * merged view tags it `[Back] [Make setup]` from a real source instead of
   * attributing it to the pipeline. The tag now carries the identity, so the
   * message no longer repeats `Script "Grupo · Script"` in its text.
   */
  pushScriptLog: PushSysLog;
  confirmScript:
    | ((
        script: PreScript,
        group: Group | null,
        groupId: string,
        origin: RunOrigin,
      ) => Promise<boolean>)
    | undefined;
  /** Checked right before spawning: the run or the block gave up meanwhile. */
  shouldAbort?: () => boolean;
  /** The process is about to be spawned. */
  onStarted?: () => void;
  portOpen?: ((port: number) => Promise<boolean>) | undefined;
  confirmTarget?:
    | ((
        target: Action | Command,
        group: Group,
        origin: RunOrigin,
      ) => Promise<boolean>)
    | undefined;
  portsOf?: ((processId: string) => readonly { port: number }[]) | undefined;
  callWorkflow?:
    | ((
        workflowId: string,
        chain: readonly string[],
        origin: RunOrigin,
      ) => WorkflowCall)
    | undefined;
  chain?: readonly string[];
  onAbort?: (abort: () => void) => void;
  onCommandStarted?: (processId: string, afterRun: CommandAfterRun) => void;
}

export interface ChildRunResult {
  ok: boolean;
  warned?: boolean;
  cancelled?: boolean;
  error?: string;
}

export type WorkflowCall =
  | { ok: false; reason: string; missing?: boolean }
  | {
      ok: true;
      name: string;
      adopted: boolean;
      result: Promise<ChildRunResult>;
      cancel: () => boolean;
    };

export function skipBrokenRef(
  handle: RunHandle,
  deps: RunOneDeps,
  missing: string,
): OneResult {
  deps.pushAggregatorLog(
    handle.aggregatorId,
    `── Referencia rota (${missing} inexistente), omitida ──`,
    'warn',
  );
  return { ok: true, code: null, skipped: true };
}
