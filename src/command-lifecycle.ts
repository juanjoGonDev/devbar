import type { Command, CommandLifecycle } from './domain-types.js';

export const MAX_LIFECYCLE_COMMAND_LENGTH = 4000;

export const PERSISTENT_LIFECYCLE: CommandLifecycle = {
  persistent: true,
  check: null,
  checkNeedsOutput: false,
  stop: null,
};

function commandLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = value.trim();
  return line && line.length <= MAX_LIFECYCLE_COMMAND_LENGTH ? line : null;
}

export function lifecycleOf(
  command: Pick<Command, 'lifecycle'>,
): CommandLifecycle {
  return command.lifecycle ?? PERSISTENT_LIFECYCLE;
}

export function isLauncher(command: Pick<Command, 'lifecycle'>): boolean {
  return !lifecycleOf(command).persistent;
}

export function hasCheck(command: Pick<Command, 'lifecycle'>): boolean {
  return lifecycleOf(command).check !== null;
}

function isDefaultLifecycle(lifecycle: CommandLifecycle): boolean {
  return (
    lifecycle.persistent && lifecycle.check === null && lifecycle.stop === null
  );
}

export function normalizeLifecycle(value: unknown): CommandLifecycle {
  if (typeof value !== 'object' || value === null) return PERSISTENT_LIFECYCLE;
  const raw = value as Record<string, unknown>;
  const persistent = raw.persistent !== false;
  const check = commandLine(raw.check);
  return {
    persistent,
    check,
    checkNeedsOutput: check !== null && raw.checkNeedsOutput === true,
    stop: commandLine(raw.stop),
  };
}

export function lifecycleField(value: unknown): {
  lifecycle?: CommandLifecycle;
} {
  const lifecycle = normalizeLifecycle(value);
  return isDefaultLifecycle(lifecycle) ? {} : { lifecycle };
}

export function lifecycleSummary(lifecycle: CommandLifecycle): string {
  const parts = [
    lifecycle.persistent ? 'persistente' : 'termina y sigue fuera',
  ];
  if (lifecycle.check) parts.push('comprobación');
  if (lifecycle.stop) parts.push('parada');
  return parts.join(' · ');
}
