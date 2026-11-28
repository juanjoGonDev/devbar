/**
 * The install modal's «Posponer…» choices, as local wall-clock instants.
 * Main validates whatever arrives (in the future, within two days).
 */
export type PostponeChoice = 'hour' | 'tonight' | 'tomorrow' | 'other';

const pad = (n: number): string => String(n).padStart(2, '0');

/** «HH:MM» of a local time. */
export function clockLabel(at: Date): string {
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The next local hour:minute strictly after `now`. */
function nextOccurrence(now: Date, hour: number, minute: number): Date {
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

/** When `choice` installs; null for «Otra hora» without a valid «HH:MM». */
export function postponeAt(
  choice: PostponeChoice,
  now: Date,
  other = '',
): Date | null {
  switch (choice) {
    case 'hour':
      return new Date(now.getTime() + 60 * 60 * 1000);
    case 'tonight':
      return nextOccurrence(now, 22, 0);
    case 'tomorrow': {
      const at = new Date(now);
      at.setDate(at.getDate() + 1);
      at.setHours(9, 0, 0, 0);
      return at;
    }
    case 'other': {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(other);
      return match
        ? nextOccurrence(now, Number(match[1]), Number(match[2]))
        : null;
    }
  }
}
