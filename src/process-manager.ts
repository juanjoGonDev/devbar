import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { isWin } from './platform.js';
import { expandTilde } from './path-helper.js';
import { buildCmdline, buildCmdlineWindows } from './parse-command.js';
import { parseProcessId } from './compound-id.js';
import { matchesPattern, stripAnsi } from './process/log-filters.js';
import { readLines } from './process/line-splitter.js';
import { levelDetectors, outputLines } from './process/output-lines.js';
import {
  buildSpawnArgs,
  forceKillTrees,
  resolveSpawnEnv,
  serviceSpawnOptions,
} from './process/spawn.js';
import { rootExited, stopTree, type StopResult } from './process/stop-tree.js';
import { ServiceJobs } from './process/service-jobs.js';
import {
  DEFAULT_LOG_BUFFER_LIMIT,
  defaultState,
  publicState,
  type ConfigStoreLike,
  type InternalState,
  type ProcessEntry,
  type ProcessManagerEvents,
  type ResolvedTarget,
  sysLine,
} from './process/state.js';
import type { LogEntry, LogLevel } from './domain-types.js';
import { createProbeNoise } from './ports/probe-noise.js';

export { buildSpawnArgs, serviceSpawnOptions } from './process/spawn.js';

/** What a service's log says when its stop gave up: its root exited
 * (stuck «Deteniendo…», forced by a retry) or still runs. */
const STOP_STUCK =
  '■ No se pudo detener del todo: queda algún proceso. Pulsa «Forzar la detención» para terminarlo.';
const STOP_FAILED =
  '■ No se pudo detener. Pulsa Detener para intentarlo de nuevo.';
/** Running, or still on its way out after a stop. */
const live = (status: string): boolean =>
  status === 'running' || status === 'stopping';
export { deriveColor } from './process/tray-color.js';
export type { ProcessEntry } from './process/state.js';

export class ProcessManager extends EventEmitter<ProcessManagerEvents> {
  private readonly states = new Map<string, InternalState>();
  private readonly logs = new Map<string, LogEntry[]>();
  // pids we asked to die — tracked on Windows ONLY: there a killed process
  // exits with a plain code (no signal), so this is how the exit handler
  // still knows the stop was ours rather than a real crash. On macOS/Linux
  // a kill always arrives as SIGTERM/SIGKILL, so the set is never needed —
  // and a stale entry (e.g. the 6.5 s give-up path, where the exit handler
  // may already have run against a replaced state) could match a REUSED
  // pid and mislabel an unrelated process's natural exit as "stopped".
  private readonly killRequested = new Set<number>();
  /** Each Windows service's job: every process it starts lives in it. */
  private readonly jobs = new ServiceJobs();
  /** The stop under way for each child: asking again joins it. */
  private readonly stops = new WeakMap<object, Promise<StopResult>>();
  /** Port detection mutes its own probe's echo here (src/ports/probe-noise). */
  readonly probeNoise = createProbeNoise();
  constructor(private readonly configStore: ConfigStoreLike) {
    super();
  }
  getLogs(id: string): LogEntry[] {
    return this.logs.get(id) ?? [];
  }
  clearLogs(id: string): boolean {
    const buffer = this.logs.get(id);
    if (!buffer) return false;
    buffer.length = 0;
    this.recount(id);
    return true;
  }
  listLogBuffers(): Array<{ id: string; lineCount: number }> {
    return [...this.logs].map(([id, buffer]) => ({
      id,
      lineCount: buffer.length,
    }));
  }
  /**
   * How many lines this process's buffer actually keeps. A running process
   * froze its limit at start(), so a setting edited since then does not apply
   * to it. Anyone mirroring the buffer must ask here instead of recomputing
   * from config, or they hold lines this buffer has already dropped.
   */
  /**
   * How many lines this buffer has ever been given. Monotonic and never reset,
   * so a restart continues the count and a line from the run before it can
   * never be mistaken for a new one.
   */
  getLogSeq(id: string): number {
    return this.logSeqs.get(id) ?? 0;
  }
  getLogLimit(id: string): number {
    const state = this.states.get(id);
    if (state) return state.logLimit;
    const resolved = this.resolveTarget(id);
    return resolved ? this.resolveLogLimit(resolved) : DEFAULT_LOG_BUFFER_LIMIT;
  }
  pushLog(id: string, entry: LogEntry): void {
    let buffer = this.logs.get(id);
    if (!buffer) this.logs.set(id, (buffer = []));
    const seq = this.getLogSeq(id) + 1;
    this.logSeqs.set(id, (entry.seq = seq));
    buffer.push(entry);
    const limit = this.getLogLimit(id);
    if (buffer.length > limit) buffer.shift();
    this.emit('log', { id, entry });
  }
  /**
   * Rewrite the newest line of `id`'s buffer in place: a carriage return
   * redrew it (a progress bar). The redraw takes a fresh `seq`, so the
   * snapshot/stream boundary keeps working, and says which one it `replaces`.
   */
  private replaceLog(id: string, entry: LogEntry): void {
    const buffer = this.logs.get(id);
    const previous = buffer?.at(-1);
    if (!buffer || previous?.seq === undefined) {
      this.pushLog(id, entry);
      return;
    }
    const seq = this.getLogSeq(id) + 1;
    this.logSeqs.set(id, (entry.seq = seq));
    entry.replaces = previous.seq;
    buffer[buffer.length - 1] = entry;
    this.emit('log', { id, entry });
  }
  removeState(id: string): void {
    this.states.delete(id);
  }
  resolveTarget(processId: unknown): ResolvedTarget | null {
    const parsed = parseProcessId(processId);
    if (parsed.kind === 'unknown' || parsed.kind === 'preAggregator')
      return null;
    const group = this.configStore.getGroup(parsed.groupId);
    if (!group) return null;
    if (parsed.kind === 'command') {
      const target = group.commands.find((c) => c.id === parsed.commandId);
      return target ? { group, target, kind: 'command' } : null;
    }
    if (parsed.kind === 'action') {
      const target = group.actions.find((a) => a.id === parsed.actionId);
      return target ? { group, target, kind: 'action' } : null;
    }
    const target = group.preScripts.find((s) => s.id === parsed.scriptId);
    return target ? { group, target, kind: 'prescript' } : null;
  }
  recount(id: string): void {
    const state = this.states.get(id);
    if (!state) return;
    const buffer = this.logs.get(id) ?? [],
      resolved = this.resolveTarget(id),
      patterns =
        resolved?.kind === 'command'
          ? resolved.target.silencedPatterns
          : { warn: [], error: [] };
    // Like `outputLines`: a workflow script's levels colour, never count.
    const counted = resolved?.kind !== 'prescript';
    let warns = 0,
      errors = 0;
    for (const entry of buffer) {
      const level = entry.originalLevel ?? entry.level;
      if (!level) continue;
      const cleaned = stripAnsi(entry.line),
        silenced = patterns[level].some((pattern) =>
          matchesPattern(pattern, cleaned),
        );
      entry.silenced = silenced;
      entry.level = silenced ? null : level;
      if (!silenced && counted) {
        if (level === 'error') errors++;
        else warns++;
      }
    }
    state.warnCount = warns;
    state.errorCount = errors;
    this.emit('change', state);
  }
  getState(id: string): InternalState {
    return this.states.get(id) ?? defaultState(id);
  }
  setState(id: string, patch: Partial<InternalState>): InternalState {
    const next = { ...this.getState(id), ...patch, id };
    this.states.set(id, next);
    this.emit('change', next);
    return next;
  }
  allStates(): ProcessEntry[] {
    const entries: ProcessEntry[] = [];
    for (const group of this.configStore.listGroups()) {
      for (const command of group.commands) {
        entries.push({
          ...publicState(this.getState(`cmd:${group.id}:${command.id}`)),
          group,
          target: command,
          kind: 'command',
        });
      }
      for (const action of group.actions) {
        entries.push({
          ...publicState(this.getState(`act:${group.id}:${action.id}`)),
          group,
          target: action,
          kind: 'action',
        });
      }
    }
    return entries;
  }
  /** The command services currently running (actions/pre-scripts are one-shots). */
  runningCommandIds(): string[] {
    return this.allStates()
      .filter((entry) => entry.kind === 'command' && entry.status === 'running')
      .map((entry) => entry.id);
  }
  /** The actions in flight: an update's restart re-runs them. */
  runningActionIds(): string[] {
    return this.allStates()
      .filter((entry) => entry.kind === 'action' && entry.status === 'running')
      .map((entry) => entry.id);
  }
  /** Everything still running, pre-scripts and confirm-gated ones included. */
  runningIds(): string[] {
    return [...this.states].flatMap(([id, s]) => (live(s.status) ? [id] : []));
  }
  /**
   * Whether `id` ends with DevBar whatever happens: a Windows service in its
   * job (see ./process/windows-job.ts).
   */
  endsWithDevBar(id: string): boolean {
    const child = this.states.get(id)?.child;
    return !!child && this.jobs.get(child) !== null;
  }
  /** Root pid of every running command: what a socket scan walks down from. */
  runningCommandRoots(): Array<{ id: string; pid: number }> {
    return this.runningCommandIds().flatMap((id) => {
      const pid = this.states.get(id)?.child?.pid;
      return pid ? [{ id, pid }] : [];
    });
  }
  private readonly logSeqs = new Map<string, number>();
  private resolveLogLimit(resolved: ResolvedTarget): number {
    if (resolved.kind === 'command' && resolved.target.maxLogLines != null)
      return resolved.target.maxLogLines;
    return (
      this.configStore.getGlobalSettings().maxLogLines ||
      DEFAULT_LOG_BUFFER_LIMIT
    );
  }
  start(processId: string): { ok: boolean; error?: string | undefined } {
    const resolved = this.resolveTarget(processId);
    if (!resolved) return { ok: false, error: 'Process not found' };
    const { group, target, kind } = resolved,
      current = this.getState(processId);
    if (current.status === 'running') return { ok: true };
    // Its port is not free yet: a second copy would collide with it.
    if (current.status === 'stopping')
      return { ok: false, error: 'Todavía se está deteniendo' };
    if (!target.command) {
      this.setState(processId, {
        status: 'stopped',
        lastError: 'No command configured',
      });
      return { ok: false, error: 'No command configured' };
    }
    const cwd =
        expandTilde(('cwd' in target ? target.cwd : null) || group.path) ||
        process.cwd(),
      // Windows: cmd.exe-compatible quoting (MSVCRT double quotes + ^
      // escapes). The POSIX builder's single quotes are meaningless to
      // cmd, and its raw join for metacharacter args would let `>`/`&`
      // become redirects and chains in cmd /c.
      cmdline = isWin
        ? buildCmdlineWindows(target.command, target.args)
        : buildCmdline(target.command, target.args),
      spawnSpec = buildSpawnArgs(cmdline);
    const spawnEnv = resolveSpawnEnv(resolved);
    // Only services get a job: what an action or a pre-script launches
    // (`code .`, `start <app>`, a daemon) breaks away, outliving it.
    const makeJob = kind === 'command' ? this.jobs.factory() : null;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(spawnSpec.file, spawnSpec.args, {
        cwd,
        env: spawnEnv,
        shell: false,
        ...serviceSpawnOptions(),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState(processId, { status: 'stopped', lastError: message });
      return { ok: false, error: message };
    }
    // Into a job at once: everything it starts from now on inherits it. A
    // process it spawns in the microseconds before this call would not.
    this.jobs.attach(child, child.pid, makeJob);
    const { warnRegex, errorRegex } = levelDetectors(resolved);
    // Until the process prints a real line, on either stream, a blank one is
    // an rc file starting up — however long that takes.
    let printed = false;
    const logLimit = this.resolveLogLimit(resolved);
    this.logs.set(processId, []);
    this.states.set(processId, {
      ...defaultState(processId),
      status: 'running',
      startedAt: Date.now(),
      child,
      logLimit,
    });
    this.pushLog(
      processId,
      sysLine(`▶ start: ${spawnSpec.description}  (cwd=${cwd})`),
    );
    this.emit('change', this.getState(processId));
    const lines = {
      warnRegex,
      errorRegex,
      // A workflow script's level only colours its own log: counting it would
      // badge the script in the logs sidebar for a line its run never judged.
      countsLevels: kind !== 'prescript',
      printedYet: () => printed,
      printing: () => void (printed = true),
      isProbeNoise: (cleaned: string) =>
        this.probeNoise.isNoise(processId, cleaned),
      silencedPatterns: (level: LogLevel) => {
        const fresh = this.resolveTarget(processId);
        return fresh?.kind === 'command'
          ? fresh.target.silencedPatterns[level]
          : [];
      },
      state: () => this.states.get(processId),
      newest: () => this.getLogs(processId).at(-1),
      push: (entry: LogEntry) => this.pushLog(processId, entry),
      redraw: (entry: LogEntry) => this.replaceLog(processId, entry),
      countsChanged: (state: InternalState) => this.emit('change', state),
    };
    readLines(child.stdout, outputLines('stdout', lines));
    readLines(child.stderr, outputLines('stderr', lines));
    child.on('error', (error) => {
      this.pushLog(
        processId,
        sysLine(`✕ spawn error: ${error.message}`, 'error'),
      );
      this.jobs.close(child);
      this.setState(processId, {
        status: 'stopped',
        lastError: `spawn error: ${error.message}`,
        child: null,
      });
    });
    child.on('exit', (code, signal) => {
      const state = this.states.get(processId);
      if (!state || state.child !== child) return;
      const killed =
        signal === 'SIGTERM' ||
        signal === 'SIGKILL' ||
        (child.pid != null && this.killRequested.delete(child.pid));
      // On Windows the kill arrives via taskkill with a NULL signal (the
      // killRequested set is win-only, so a signalless killed exit can
      // only be a taskkill) — label it instead of logging "(null)".
      this.pushLog(
        processId,
        killed
          ? sysLine(`■ stopped (${signal ?? 'taskkill'})`)
          : sysLine(`■ exited with code ${code}`, code !== 0 ? 'error' : null),
      );
      const lastError =
        killed || code === 0 ? null : `exited with code ${code}`;
      const ended = { lastError, lastFinishedAt: Date.now(), child: null };
      const end = (): void => {
        if (!this.owns(processId, child)) return;
        // Its job is let go of, never ended: what the root left running on
        // its own (a turbo or Gradle daemon) is the user's to keep.
        this.jobs.close(child);
        if (kind === 'command')
          return void this.setState(processId, { ...ended, status: 'stopped' });
        this.setState(processId, {
          ...ended,
          status: 'done',
          lastExitCode: code,
        });
        this.emit('action:done', { processId, code, group, target });
      };
      // A stop under way settles a service once its job is empty too.
      if (this.stops.has(child) && this.jobs.holdEnding(child, end)) return;
      end();
    });
    return { ok: true };
  }
  /**
   * The last resort when the process is about to be terminated (Windows
   * ending the session): every tree forced down at once, waited for while
   * its budget lasts, only dispatched after (see `forceKillTrees`).
   */
  forceKillAll(): void {
    const children = [...this.states.values()].flatMap((state) =>
      live(state.status) && state.child ? [state.child] : [],
    );
    for (const child of children)
      if (isWin && child.pid != null) this.killRequested.add(child.pid);
    // A job ends every process of its service at once; the rest by tree.
    forceKillTrees(this.jobs.forceAll(children));
  }
  /**
   * Stops every running service. A service whose stop FAILED (kill error or
   * the 6.5 s give-up) keeps its running state + handle: it is reported in
   * `failed`, so callers can refuse to proceed on a half-stopped fleet
   * (config import) or log what is still alive (shutdown) — the entry also
   * survives for a later stop() to retry/escalate.
   */
  async stopAll(): Promise<{ ok: boolean; failed: string[] }> {
    const ids = this.runningIds();
    const results = await Promise.all(
      ids.map(async (id) => ({ id, result: await this.stop(id) })),
    );
    const failed = results.filter((r) => !r.result.ok).map((r) => r.id);
    // Confirmed-stopped entries (including earlier stopped ones) release
    // their state and log buffers; failed running ones are kept on purpose.
    for (const [id, state] of [...this.states]) {
      if (!live(state.status) || !state.child) {
        this.states.delete(id);
        this.logs.delete(id);
      }
    }
    return { ok: failed.length === 0, failed };
  }
  stop(id: string): Promise<StopResult> {
    const state = this.states.get(id);
    // A second click, or stopAll during a stop: no second helper or timer.
    const inFlight = state?.child && this.stops.get(state.child);
    if (inFlight) return inFlight;
    // A failed stop whose root had exited is still `stopping`: stoppable.
    if (!state?.child || !live(state.status)) {
      this.setState(id, { status: 'stopped', child: null });
      return Promise.resolve({ ok: true });
    }
    const child = state.child;
    // Windows-only: on macOS/Linux the kill arrives as a signal, which the
    // exit handler sees directly (see killRequested).
    if (isWin && child.pid != null) this.killRequested.add(child.pid);
    // «Deteniendo…» until every process of it is gone: no stop or start
    // meanwhile.
    this.setState(id, { status: 'stopping', lastError: null });
    const stopping = stopTree(child, ...this.jobs.stopPlan(child), id).then(
      (result) => this.settleStop(id, child, result),
    );
    this.stops.set(child, stopping);
    void stopping.finally(() => this.stops.delete(child));
    return stopping;
  }
  /** Whether `id`'s current run is still `child`'s. */
  private owns(id: string, child: object): boolean {
    return this.states.get(id)?.child === child;
  }
  private settleStop(
    id: string,
    child: ChildProcessWithoutNullStreams,
    result: StopResult,
  ): StopResult {
    // Drop the pid BEFORE resolving: the give-up path settles while the
    // child may still be alive, so its later exit may run against a
    // replaced state and never delete it — a stale entry could then match
    // a reused pid.
    if (child.pid != null) this.killRequested.delete(child.pid);
    // Left by a service's root exit, settled once its job is empty (with
    // no job, its exit already settled it).
    const end =
      this.jobs.takeEnding(child) ??
      (() => {
        this.jobs.close(child);
        if (this.owns(id, child))
          this.setState(id, { status: 'stopped', child: null });
      });
    const ours = this.owns(id, child);
    // Said in the service's own log too: the control alone does not say why.
    if (!result.ok && ours)
      this.pushLog(id, sysLine(rootExited(child) ? STOP_STUCK : STOP_FAILED));
    // A stop succeeds only once its root's exit was told (stopTree).
    if (result.ok) end();
    else if (!result.ok && ours && rootExited(child)) {
      // Its root is gone but something of it is not: never `running` again
      // (a later stop reaches the job only); stopped once the job drains.
      this.setState(id, { lastError: result.error ?? null });
      this.jobs.holdUntilDrained(child, end, () => this.owns(id, child));
    } else if (!result.ok && ours)
      // Failed stop (kill error or the give-up) with the root alive: keep
      // it RUNNING with its handle so a later start() cannot launch a
      // duplicate on the same port — its exit settles it when it dies.
      this.setState(id, { status: 'running', lastError: result.error ?? null });
    return result;
  }
}
