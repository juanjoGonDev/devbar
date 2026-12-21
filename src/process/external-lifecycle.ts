import type {
  CommandLifecycle,
  LogEntry,
  ProcessStatus,
} from '../domain-types.js';
import type { RunOrigin } from '../run-origin.js';
import type { StopResult } from './stop-tree.js';
import { sysLine } from './state.js';
import {
  checkPassed,
  runShellLine,
  type ShellLineRunner,
} from './shell-line.js';

const EXTERNAL_POLL_MS = 15_000;
const CHECK_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 120_000;
const LAUNCH_GRACE_MS = 30_000;
const LAUNCH_RETRY_MS = 2_000;

interface ExternalTarget {
  lifecycle: CommandLifecycle;
  cwd: string;
  env: NodeJS.ProcessEnv;
  asks: boolean;
}

export interface ExternalHost {
  target(id: string): ExternalTarget | null;
  status(id: string): ProcessStatus;
  hasChild(id: string): boolean;
  update(
    id: string,
    patch: { status: ProcessStatus; lastError?: string | null },
  ): void;
  log(id: string, entry: LogEntry): void;
}

export interface ExternalOptions {
  run?: ShellLineRunner;
  pollMs?: number;
  launchGraceMs?: number;
  launchRetryMs?: number;
}

const DECLINED = 'Parada cancelada: no se ha ejecutado su comando';
const CHANGED =
  'El comando ha cambiado mientras se confirmaba: no se ha ejecutado su parada';
const LEFT_OUTSIDE = 'Detenido; no se ha ejecutado su comando de parada';

class Asker {
  private readonly controller = new AbortController();
  private waiting = 0;
  private held = false;
  readonly signal = this.controller.signal;

  enlist(signal: AbortSignal | undefined): void {
    if (!signal) {
      this.held = true;
      return;
    }
    this.waiting += 1;
    if (signal.aborted) this.leave();
    else signal.addEventListener('abort', () => this.leave(), { once: true });
  }

  private leave(): void {
    this.waiting -= 1;
    if (this.waiting === 0 && !this.held) this.controller.abort();
  }
}

function untilAborted(
  stopping: Promise<StopResult>,
  signal: AbortSignal,
): Promise<StopResult> {
  const aborted = new Promise<StopResult>((resolve) => {
    const done = (): void =>
      resolve({ ok: false, error: DECLINED, cancelled: true });
    if (signal.aborted) done();
    else signal.addEventListener('abort', done, { once: true });
  });
  return Promise.race([stopping, aborted]);
}

function sameTarget(
  before: ExternalTarget,
  after: ExternalTarget | null,
): boolean {
  return (
    after !== null &&
    after.lifecycle.stop === before.lifecycle.stop &&
    after.cwd === before.cwd &&
    JSON.stringify(after.env) === JSON.stringify(before.env)
  );
}

export class ExternalLifecycle {
  private readonly up = new Set<string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stops = new Map<string, Promise<StopResult>>();
  private readonly launches = new Map<string, symbol>();
  private readonly asking = new Set<string>();
  private readonly askers = new Map<string, Asker>();
  private readonly run: ShellLineRunner;
  private readonly pollMs: number;
  private readonly launchGraceMs: number;
  private readonly launchRetryMs: number;
  private closed = false;
  confirmStop:
    | ((
        id: string,
        line: string,
        signal?: AbortSignal,
        origin?: RunOrigin,
      ) => Promise<boolean>)
    | null = null;

  constructor(
    private readonly host: ExternalHost,
    options: ExternalOptions = {},
  ) {
    this.run = options.run ?? runShellLine;
    this.pollMs = options.pollMs ?? EXTERNAL_POLL_MS;
    this.launchGraceMs = options.launchGraceMs ?? LAUNCH_GRACE_MS;
    this.launchRetryMs = options.launchRetryMs ?? LAUNCH_RETRY_MS;
  }

  readonly isUp = (id: string): boolean => this.up.has(id);

  readonly isTracked = (id: string): boolean =>
    this.up.has(id) || this.launches.has(id) || this.stops.has(id);

  forget(id: string): void {
    this.up.delete(id);
    this.launches.delete(id);
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  shutdown(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  async check(id: string): Promise<boolean | null> {
    const target = this.host.target(id);
    const line = target?.lifecycle.check ?? null;
    if (!target || line === null) return null;
    const result = await this.run(line, {
      cwd: target.cwd,
      env: target.env,
      timeoutMs: CHECK_TIMEOUT_MS,
      ownOutputOnly: target.lifecycle.checkNeedsOutput,
    });
    if (result.timedOut) return null;
    return checkPassed(result, target.lifecycle.checkNeedsOutput);
  }

  async launched(id: string): Promise<void> {
    const token = Symbol(id);
    this.launches.set(id, token);
    try {
      await this.settleLaunch(id, token);
    } finally {
      if (this.launches.get(id) === token) this.launches.delete(id);
    }
  }

  private async settleLaunch(id: string, token: symbol): Promise<void> {
    const deadline = Date.now() + this.launchGraceMs;
    let passed = await this.check(id);
    while (
      passed === false &&
      Date.now() < deadline &&
      this.awaitingLaunch(id, token)
    ) {
      await new Promise((resolve) => setTimeout(resolve, this.launchRetryMs));
      if (!this.awaitingLaunch(id, token)) return;
      passed = await this.check(id);
    }
    if (!this.awaitingLaunch(id, token)) return;
    if (passed === false) {
      const reason =
        'Ha terminado y la comprobación dice que no está en marcha';
      this.host.log(id, sysLine(`✕ ${reason}`, 'error'));
      this.host.update(id, { status: 'stopped', lastError: reason });
      return;
    }
    this.adopt(id, 'Sigue en marcha fuera de DevBar');
  }

  private awaitingLaunch(id: string, token: symbol): boolean {
    return (
      this.launches.get(id) === token &&
      !this.closed &&
      this.isLauncher(id) &&
      !this.up.has(id) &&
      !this.host.hasChild(id) &&
      this.host.status(id) === 'running'
    );
  }

  async detect(ids: readonly string[]): Promise<void> {
    await Promise.all(
      ids.map(async (id) => {
        if (this.up.has(id) || this.host.status(id) !== 'stopped') return;
        const passed = await this.check(id);
        if (passed !== true || this.closed) return;
        if (this.up.has(id) || this.host.status(id) !== 'stopped') return;
        if (!this.isLauncher(id)) return;
        this.adopt(id, 'En marcha fuera de DevBar');
      }),
    );
  }

  reconcile(): void {
    for (const id of new Set([...this.up, ...this.launches.keys()])) {
      if (this.isLauncher(id) || this.stops.has(id)) continue;
      this.release(id);
    }
  }

  private release(id: string): void {
    this.forget(id);
    this.host.log(
      id,
      sysLine(
        '■ Ya no termina por su cuenta: DevBar deja de seguirlo, pero lo de fuera puede seguir en marcha',
        'warn',
      ),
    );
    this.host.update(id, { status: 'stopped' });
  }

  private isLauncher(id: string): boolean {
    return this.host.target(id)?.lifecycle.persistent === false;
  }

  settling(): Promise<unknown> {
    const running = [...this.stops].filter(([id]) => !this.asking.has(id));
    return Promise.allSettled(running.map(([, stopping]) => stopping));
  }

  after(
    id: string,
    wasLive: boolean,
    stopping: Promise<StopResult>,
    signal?: AbortSignal,
    origin?: RunOrigin,
  ): Promise<StopResult> {
    const line = this.host.target(id)?.lifecycle.stop ?? null;
    if (!wasLive || line === null) return stopping;
    return stopping.then((result) =>
      result.ok ? this.stop(id, 'stopped', signal, origin) : result,
    );
  }

  stop(
    id: string,
    onFailure: ProcessStatus = 'running',
    signal?: AbortSignal,
    origin?: RunOrigin,
  ): Promise<StopResult> {
    const inFlight = this.stops.get(id);
    if (inFlight) {
      this.askers.get(id)?.enlist(signal);
      return signal ? untilAborted(inFlight, signal) : inFlight;
    }
    const asker = new Asker();
    asker.enlist(signal);
    this.askers.set(id, asker);
    const stopping = this.runStop(id, onFailure, asker.signal, origin).finally(
      () => {
        this.stops.delete(id);
        this.askers.delete(id);
      },
    );
    this.stops.set(id, stopping);
    return signal ? untilAborted(stopping, signal) : stopping;
  }

  private adopt(id: string, note: string): void {
    this.up.add(id);
    this.host.log(id, sysLine(`● ${note}`));
    this.host.update(id, { status: 'running', lastError: null });
    this.schedule(id);
  }

  private schedule(id: string): void {
    if (this.closed || !this.up.has(id) || this.timers.has(id)) return;
    if (this.host.target(id)?.lifecycle.check == null) return;
    const timer = setTimeout(() => void this.poll(id, timer), this.pollMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  private async poll(
    id: string,
    timer: ReturnType<typeof setTimeout>,
  ): Promise<void> {
    if (this.timers.get(id) !== timer) return;
    if (!this.up.has(id)) return void this.timers.delete(id);
    if (this.stops.has(id)) return this.reschedule(id, timer);
    const passed = await this.check(id);
    if (this.timers.get(id) !== timer || !this.up.has(id)) return;
    if (this.stops.has(id)) return this.reschedule(id, timer);
    if (passed === false) {
      this.forget(id);
      this.host.log(
        id,
        sysLine('■ Ya no está en marcha: la comprobación ha fallado', 'warn'),
      );
      this.host.update(id, { status: 'stopped' });
      return;
    }
    this.reschedule(id, timer);
  }

  private reschedule(id: string, timer: ReturnType<typeof setTimeout>): void {
    if (this.timers.get(id) === timer) this.timers.delete(id);
    this.schedule(id);
  }

  private async runStop(
    id: string,
    onFailure: ProcessStatus,
    signal: AbortSignal,
    origin?: RunOrigin,
  ): Promise<StopResult> {
    this.launches.delete(id);
    const target = this.host.target(id);
    const line = target?.lifecycle.stop ?? null;
    if (!target || line === null) {
      this.forget(id);
      this.host.log(
        id,
        sysLine(
          '■ Sin comando de parada: DevBar deja de seguirlo, pero lo de fuera sigue en marcha',
          'warn',
        ),
      );
      this.host.update(id, { status: 'stopped', lastError: null });
      return { ok: true };
    }
    const asks = target.asks && this.confirmStop !== null;
    const waits = asks && onFailure === 'running';
    if (!waits) this.host.update(id, { status: 'stopping', lastError: null });
    if (asks) {
      if (!(await this.confirmed(id, line, signal, origin)))
        return this.decline(id, onFailure, DECLINED);
      if (!sameTarget(target, this.host.target(id)))
        return this.decline(id, onFailure, CHANGED);
    }
    if (waits) this.host.update(id, { status: 'stopping', lastError: null });
    this.host.log(id, sysLine(`■ Deteniendo con: ${line}`));
    const result = await this.run(line, {
      cwd: target.cwd,
      env: target.env,
      timeoutMs: STOP_TIMEOUT_MS,
      onLine: (text, stream) =>
        this.host.log(id, { ts: Date.now(), stream, level: null, line: text }),
    });
    if (result.code === 0 && !result.timedOut) {
      this.forget(id);
      this.host.log(id, sysLine('■ Detenido'));
      this.host.update(id, { status: 'stopped', lastError: null });
      return { ok: true };
    }
    const error = result.timedOut
      ? 'El comando de parada no ha terminado a tiempo'
      : `El comando de parada ha fallado (${result.error ?? `salida ${result.code ?? '?'}`})`;
    this.host.log(id, sysLine(`✕ ${error}`, 'error'));
    this.settle(id, onFailure, error);
    return { ok: false, error };
  }

  private async confirmed(
    id: string,
    line: string,
    signal: AbortSignal,
    origin?: RunOrigin,
  ): Promise<boolean> {
    if (this.closed || !this.confirmStop) return false;
    this.asking.add(id);
    try {
      return (await this.confirmStop(id, line, signal, origin)) && !this.closed;
    } finally {
      this.asking.delete(id);
    }
  }

  private decline(
    id: string,
    onFailure: ProcessStatus,
    error: string,
  ): StopResult {
    if (onFailure === 'running') {
      this.host.log(id, sysLine(`■ ${error}`, 'warn'));
      this.settle(id, onFailure, null);
      return { ok: false, error, cancelled: true };
    }
    const shown = error === DECLINED ? LEFT_OUTSIDE : error;
    this.forget(id);
    this.host.log(id, sysLine(`■ ${shown}`, 'warn'));
    this.host.update(id, { status: 'stopped', lastError: null });
    return { ok: false, error: shown, cancelled: true };
  }

  private settle(
    id: string,
    status: ProcessStatus,
    lastError: string | null,
  ): void {
    this.host.update(id, { status, lastError });
    if (status !== 'running') return;
    if (!this.isLauncher(id)) return this.release(id);
    this.up.add(id);
    this.schedule(id);
  }
}
