import type { UpdateStatus } from '../src/ipc-contract.js';

/**
 * «HH:MM» of the install the user postponed with «Instalar a las…», while
 * the version it is about is the one staged; null otherwise.
 */
export function scheduledInstallTime(
  status: UpdateStatus | null,
): string | null {
  const scheduled = status?.scheduledInstall;
  if (!scheduled || status?.staged?.version !== scheduled.version) return null;
  const at = new Date(scheduled.at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
