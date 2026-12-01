import type { UpdateStatus } from '../src/ipc-contract.js';

const DAY_NAMES = ['', 'mañana ', 'pasado mañana '];

/**
 * What the install the user postponed with «Posponer…» says — «Se instalará
 * a las 22:00», «Se instalará mañana a las 09:00», or, once its time went
 * by unattended, «Instalación pendiente (era a las 22:00)» — while the
 * version it is about is the one staged; null otherwise. `now` is
 * injectable for tests.
 */
export function scheduledInstallWhen(
  status: UpdateStatus | null,
  now: Date = new Date(),
): string | null {
  const scheduled = status?.scheduledInstall;
  if (!scheduled || status?.staged?.version !== scheduled.version) return null;
  const at = new Date(scheduled.at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const midnight = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  const time = `a las ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const date = `el ${pad(at.getDate())}/${pad(at.getMonth() + 1)} `;
  if (at.getTime() <= now.getTime())
    return `Instalación pendiente (era ${days === 0 ? '' : date}${time})`;
  // A postponed install is at most two days ahead; anything else is dated.
  return `Se instalará ${DAY_NAMES[days] ?? date}${time}`;
}
