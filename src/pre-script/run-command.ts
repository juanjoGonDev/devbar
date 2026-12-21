import type {
  Command,
  CommandNodeRef,
  CommandReadyCondition,
  Group,
  LogEntry,
} from '../domain-types.js';
import { makeCommandId } from '../compound-id.js';
import { safeRegex, stripAnsi } from '../process/log-filters.js';
import { stopSingleModeSiblings } from '../process/single-mode.js';
import { tcpPortOpen } from '../ports/tcp-open.js';
import {
  skipBrokenRef,
  type OneResult,
  type RunHandle,
  type RunOneDeps,
} from './node-contract.js';

export const READY_POLL_MS = 250;
const READY_PROBE_MS = 1000;

type ReadyOutcome = 'ready' | 'exited' | 'timeout' | 'aborted' | 'unchecked';
type Probe = () => Promise<boolean | null>;

function readyProbe(
  ready: CommandReadyCondition,
  pid: string,
  deps: RunOneDeps,
): Probe | null {
  if (ready.on === 'port' && ready.port !== null) {
    const port = ready.port;
    return () => (deps.portOpen ?? tcpPortOpen)(port);
  }
  if (ready.on !== 'check') return null;
  const external = deps.processManager.external;
  return external ? () => external.check(pid) : () => Promise.resolve(null);
}

function probeUntilReady(
  probe: Probe,
  isSettled: () => boolean,
  alive: () => boolean,
  settle: (outcome: ReadyOutcome) => void,
): () => void {
  let busy = false;
  const tick = (): void => {
    if (busy || isSettled()) return;
    busy = true;
    probe().then(
      (answer) => {
        busy = false;
        if (answer === true && alive()) settle('ready');
        else if (answer === null) settle('unchecked');
      },
      () => (busy = false),
    );
  };
  const timer = setInterval(tick, READY_PROBE_MS);
  tick();
  return () => clearInterval(timer);
}

interface CommandTarget {
  ref: CommandNodeRef;
  group: Group;
  command: Command;
  pid: string;
  label: string;
}

function statusOf(deps: RunOneDeps, pid: string): string {
  return deps.processManager.getState?.(pid).status ?? 'stopped';
}

function portReady(
  deps: RunOneDeps,
  pid: string,
  port: number | null,
): boolean {
  const ports = deps.portsOf?.(pid) ?? [];
  return port === null
    ? ports.length > 0
    : ports.some((entry) => entry.port === port);
}

function logMatcher(pattern: string): RegExp {
  return safeRegex(pattern) ?? /(?!)/;
}

function readyDescription(ready: CommandReadyCondition): string {
  switch (ready.on) {
    case 'spawn':
      return 'arrancado';
    case 'port':
      return ready.port === null
        ? 'escucha en un puerto'
        : `escucha en el puerto ${ready.port}`;
    case 'log':
      return 'su log ha dado la señal';
    case 'delay':
      return `han pasado ${ready.secs} s`;
    case 'check':
      return 'su comprobación pasa';
  }
}

function waitReady(
  target: CommandTarget,
  deps: RunOneDeps,
): Promise<ReadyOutcome> {
  const { ref, pid } = target;
  const { ready } = ref;
  const { processManager } = deps;
  return new Promise((resolve) => {
    const cleanups: (() => void)[] = [];
    let settled = false;
    const settle = (outcome: ReadyOutcome): void => {
      if (settled) return;
      settled = true;
      for (const cleanup of cleanups) cleanup();
      resolve(outcome);
    };
    deps.onAbort?.(() => settle('aborted'));
    if (ready.on === 'spawn') {
      settle('ready');
      return;
    }
    if (ready.on === 'log') {
      const matcher = logMatcher(ready.pattern);
      const listener = ({
        id,
        entry,
      }: {
        id: string;
        entry: LogEntry;
      }): void => {
        if (
          id === pid &&
          entry.stream !== 'sys' &&
          matcher.test(stripAnsi(entry.line))
        )
          settle('ready');
      };
      processManager.on('log', listener);
      cleanups.push(() => processManager.removeListener('log', listener));
    }
    if (ready.on === 'delay') {
      const timer = setTimeout(() => settle('ready'), ready.secs * 1000);
      cleanups.push(() => clearTimeout(timer));
    }
    const probe = readyProbe(ready, pid, deps);
    if (probe)
      cleanups.push(
        probeUntilReady(
          probe,
          () => settled,
          () => statusOf(deps, pid) === 'running',
          settle,
        ),
      );
    const poll = setInterval(() => {
      if (statusOf(deps, pid) !== 'running') settle('exited');
      else if (ready.on === 'port' && portReady(deps, pid, ready.port))
        settle('ready');
    }, READY_POLL_MS);
    cleanups.push(() => clearInterval(poll));
    if (ref.readyTimeoutSecs !== null) {
      const timer = setTimeout(
        () => settle('timeout'),
        ref.readyTimeoutSecs * 1000,
      );
      cleanups.push(() => clearTimeout(timer));
    }
  });
}

function resolveTarget(
  ref: CommandNodeRef,
  deps: RunOneDeps,
): CommandTarget | null {
  const group = deps.configStore.getGroup(ref.groupId);
  const command = group?.commands.find(
    (candidate) => candidate.id === ref.commandId,
  );
  if (!group || !command) return null;
  return {
    ref,
    group,
    command,
    pid: makeCommandId(ref.groupId, ref.commandId),
    label: `Comando «${command.name}»`,
  };
}

function narrator(
  handle: RunHandle,
  deps: RunOneDeps,
): (line: string, level?: 'warn' | 'error' | null) => void {
  return (line, level = null) =>
    deps.pushAggregatorLog(handle.aggregatorId, `── ${line} ──`, level);
}

function failure(
  reason: string,
  error: string,
  extra: Partial<OneResult> = {},
): OneResult {
  return { ok: false, code: null, error, reason, ...extra };
}

function asking(deps: RunOneDeps): AbortSignal {
  const controller = new AbortController();
  if (deps.shouldAbort?.() === true) controller.abort();
  else deps.onAbort?.(() => controller.abort());
  return controller.signal;
}

async function stopNode(
  target: CommandTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const say = narrator(handle, deps);
  if (deps.shouldAbort?.() === true)
    return failure('Cancelado', 'aborted', { cancelled: true });
  deps.onStarted?.();
  const result = await deps.processManager.stop(
    target.pid,
    asking(deps),
    handle.origin,
  );
  if (!result.ok && deps.shouldAbort?.() === true)
    return failure('Cancelado', 'aborted', { cancelled: true });
  if (result.cancelled === true && statusOf(deps, target.pid) === 'stopped') {
    say(`${target.label} detenido; no se ha ejecutado su comando de parada`);
    return { ok: true, code: null };
  }
  if (!result.ok) {
    const reason = `No se ha podido detener: ${result.error ?? 'error desconocido'}`;
    say(`${target.label}: ${reason}`, 'error');
    return failure(reason, 'stop_failed');
  }
  say(`${target.label} detenido`);
  return { ok: true, code: null };
}

async function prepareStart(
  target: CommandTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<string | null> {
  const { processManager } = deps;
  if (
    target.ref.op === 'restart' ||
    statusOf(deps, target.pid) === 'stopping'
  ) {
    const stopped = await processManager.stop(
      target.pid,
      asking(deps),
      handle.origin,
    );
    if (target.ref.op === 'restart' && !stopped.ok)
      return stopped.error ?? 'error desconocido';
  }
  return stopSingleModeSiblings(
    target.group,
    target.pid,
    {
      getState: (pid) => ({ status: statusOf(deps, pid) }),
      stop: (pid, signal, origin) => processManager.stop(pid, signal, origin),
    },
    asking(deps),
    handle.origin,
  );
}

async function settleReady(
  target: CommandTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const say = narrator(handle, deps);
  const outcome = await waitReady(target, deps);
  const { ref, pid, label } = target;
  if (outcome === 'ready') {
    say(`${label} listo: ${readyDescription(ref.ready)}`);
    return { ok: true, code: null };
  }
  if (outcome === 'unchecked') {
    void deps.processManager.stop(pid);
    const reason = 'El comando no tiene comprobación';
    say(`${label}: ${reason}`, 'error');
    return failure(reason, 'no_check');
  }
  if (outcome === 'exited') {
    const reason = 'Ha terminado antes de estar listo';
    say(`${label}: ${reason}`, 'error');
    return failure(reason, 'exited_before_ready');
  }
  void deps.processManager.stop(pid);
  if (outcome === 'aborted')
    return failure('Cancelado', 'aborted', { cancelled: true });
  const reason = `No ha estado listo en ${ref.readyTimeoutSecs ?? 0} s`;
  say(`${label}: ${reason}`, 'error');
  return failure(reason, 'ready_timeout');
}

function adopted(
  target: CommandTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): OneResult {
  narrator(handle, deps)(`${target.label} ya estaba en marcha`);
  return { ok: true, code: null };
}

async function startNode(
  target: CommandTarget,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const say = narrator(handle, deps);
  const { ref, pid, label, command, group } = target;
  if (ref.op === 'start' && statusOf(deps, pid) === 'running') {
    deps.onStarted?.();
    return adopted(target, handle, deps);
  }
  if (command.confirm) {
    const confirmed = deps.confirmTarget
      ? await deps.confirmTarget(command, group, handle.origin)
      : false;
    if (!confirmed)
      return failure('Cancelado por el usuario', 'confirm_declined', {
        cancelled: true,
      });
  }
  if (deps.shouldAbort?.() === true)
    return failure('Cancelado', 'aborted', { cancelled: true });
  deps.onStarted?.();
  const stopError = await prepareStart(target, handle, deps);
  if (stopError !== null && deps.shouldAbort?.() === true)
    return failure('Cancelado', 'aborted', { cancelled: true });
  if (stopError !== null) {
    const reason = `No se ha podido reiniciar: ${stopError}`;
    say(`${label}: ${reason}`, 'error');
    return failure(reason, 'restart_failed');
  }
  if (deps.shouldAbort?.() === true)
    return failure('Cancelado', 'aborted', { cancelled: true });
  if (statusOf(deps, pid) === 'running') return adopted(target, handle, deps);
  const started = deps.processManager.start(pid, handle.origin);
  if (!started.ok) {
    const reason = `No ha podido arrancar: ${started.error ?? 'error desconocido'}`;
    say(`${label}: ${reason}`, 'error');
    return failure(reason, 'start_failed');
  }
  deps.onCommandStarted?.(pid, ref.afterRun);
  say(`${label} arrancado, esperando a que esté listo`);
  return settleReady(target, handle, deps);
}

export function runCommandNode(
  ref: CommandNodeRef,
  handle: RunHandle,
  deps: RunOneDeps,
): Promise<OneResult> {
  const target = resolveTarget(ref, deps);
  if (!target)
    return Promise.resolve(skipBrokenRef(handle, deps, 'grupo o comando'));
  return ref.op === 'stop'
    ? stopNode(target, handle, deps)
    : startNode(target, handle, deps);
}
