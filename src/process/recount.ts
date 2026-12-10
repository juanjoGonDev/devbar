import type { LogEntry } from '../domain-types.js';
import { matchesPattern, stripAnsi } from './log-filters.js';
import type { ResolvedTarget } from './state.js';

export function recountLevels(
  buffer: readonly LogEntry[],
  resolved: ResolvedTarget | null,
): { warns: number; errors: number } {
  const patterns =
    resolved?.kind === 'command'
      ? resolved.target.silencedPatterns
      : { warn: [], error: [] };
  // Like `outputLines`: a workflow script's levels colour, never count.
  const counted = resolved?.kind !== 'prescript';
  let warns = 0;
  let errors = 0;
  for (const entry of buffer) {
    const level = entry.originalLevel ?? entry.level;
    if (!level) continue;
    const cleaned = stripAnsi(entry.line);
    const silenced = patterns[level].some((pattern) =>
      matchesPattern(pattern, cleaned),
    );
    entry.silenced = silenced;
    entry.level = silenced ? null : level;
    if (!silenced && counted) {
      if (level === 'error') errors++;
      else warns++;
    }
  }
  return { warns, errors };
}
