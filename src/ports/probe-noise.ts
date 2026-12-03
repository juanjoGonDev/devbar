/**
 * The lines DevBar's own port checks make a service print (its 404 for the
 * probe's `GET /`, a TLS server's failed handshake for a bare connect), muted
 * per process until a moment after the check answers: they stay in the log,
 * but never count as the service's errors. Each matcher keeps its own
 * window, so a narrow mute never cuts a wider one short.
 */
export interface ProbeNoise {
  mute(id: string, until: number, matches: (line: string) => boolean): void;
  /** Whether `line`, printed now by `id`, is the echo of a check. */
  isNoise(id: string, line: string): boolean;
}

type Matcher = (line: string) => boolean;

export function createProbeNoise(now: () => number = Date.now): ProbeNoise {
  /** Process → matcher → the time its window ends. */
  const windows = new Map<string, Map<Matcher, number>>();
  return {
    mute(id, until, matches) {
      const byMatcher = windows.get(id) ?? new Map<Matcher, number>();
      byMatcher.set(matches, until);
      windows.set(id, byMatcher);
    },
    isNoise(id, line) {
      const time = now();
      for (const [matches, until] of windows.get(id) ?? [])
        if (time < until && matches(line)) return true;
      return false;
    },
  };
}
