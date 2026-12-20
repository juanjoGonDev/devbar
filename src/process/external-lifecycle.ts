import type {
  CommandLifecycle,
  LogEntry,
  ProcessStatus,
} from '../domain-types.js';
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

interface ExternalTarget {
  lifecycle: CommandLifecycle;
  cwd: string;
  env: NodeJS.ProcessEnv;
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
}

export class ExternalLifecycle {
  private readonly up = new Set<string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stops = new Map<string, Promise<StopResult>>();
  private readonly run: ShellLineRunner;
  private readonly pollMs: number;
  private closed = false;

  constructor(
    private readonly host: ExternalHost,
    options: ExternalOptions = {},
  ) {
    this.run = options.run ?? runShellLine;
    this.pollMs = options.pollMs ?? EXTERNAL_POLL_MS;
  }

  isUp(id: string): boolean {
    return this.up.has(id);
  }

  forget(id: string): void {
    this.up.delete(id);
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  shutdown(): void {
    this.closed = true;
    for (const id of [...this.up]) this.forget(id);
  }

  async check(id: string): Promise<boolean | null> {
    const target = this.host.target(id);
    const line = target?.lifecycle.check ?? null;
    if (!target || line === null) return null;
    const result = await this.run(line, {
      cwd: target.cwd,
      env: target.env,
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    return checkPassed(result, target.lifecycle.checkNeedsOutput);
  }

  async launched(id: string): Promise<void> {
    const passed = await this.check(id);
    if (this.closed || this.host.hasChild(id)) return;
    if (this.host.status(id) !== 'running') return;
    if (passed === false) {
      const reason =
        'Ha terminado y la comprobación dice que no está en marcha';
      this.host.log(id, sysLine(`✕ ${reason}`, 'error'));
      this.host.update(id, { status: 'stopped', lastError: reason });
      return;
    }
    this.adopt(id, 'Sigue en marcha fuera de DevBar');
  }

  async detect(ids: readonly string[]): Promise<void> {
    await Promise.all(
      ids.map(async (id) => {
        if (this.up.has(id) || this.host.status(id) !== 'stopped') return;
        const passed = await this.check(id);
        if (passed !== true || this.closed) return;
        if (this.up.has(id) || this.host.status(id) !== 'stopped') return;
        this.adopt(id, 'En marcha fuera de DevBar');
      }),
    );
  }

  after(
    id: string,
    wasLive: boolean,
    stopping: Promise<StopResult>,
  ): Promise<StopResult> {
    const line = this.host.target(id)?.lifecycle.stop ?? null;
    if (!wasLive || line === null) return stopping;
    return stopping.then((result) =>
      result.ok ? this.stop(id, 'stopped') : result,
    );
  }

  stop(id: string, onFailure: ProcessStatus = 'running'): Promise<StopResult> {
    const inFlight = this.stops.get(id);
    if (inFlight) return inFlight;
    const stopping = this.runStop(id, onFailure).finally(() =>
      this.stops.delete(id),
    );
    this.stops.set(id, stopping);
    return stopping;
  }

  private adopt(id: string, note: string): void {
    this.up.add(id);
    this.host.log(id, sysLine(`● ${note}`));
    this.host.update(id, { status: 'running', lastError: null });
    this.schedule(id);
  }

  private schedule(id: string): void {
    if (this.closed || !this.up.has(id)) return;
    if (this.host.target(id)?.lifecycle.check == null) return;
    const timer = setTimeout(() => void this.poll(id), this.pollMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  private async poll(id: string): Promise<void> {
    this.timers.delete(id);
    if (!this.up.has(id) || this.stops.has(id)) return;
    const passed = await this.check(id);
    if (!this.up.has(id) || this.stops.has(id)) return;
    if (passed === false) {
      this.forget(id);
      this.host.log(
        id,
        sysLine('■ Ya no está en marcha: la comprobación ha fallado', 'warn'),
      );
      this.host.update(id, { status: 'stopped' });
      return;
    }
    this.schedule(id);
  }

  private async runStop(
    id: string,
    onFailure: ProcessStatus,
  ): Promise<StopResult> {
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
    this.host.update(id, { status: 'stopping', lastError: null });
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
    this.host.update(id, { status: onFailure, lastError: error });
    return { ok: false, error };
  }
}
