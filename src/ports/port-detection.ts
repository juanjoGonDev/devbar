/**
 * Ties the three detection sources to the port registry, per running COMMAND
 * (actions and pre-scripts are one-shots and never get ports):
 *
 * - its log lines announce URLs (`extractLogPorts`) and name the tool;
 * - socket scans report what its process tree really listens on;
 * - an HTTP probe classifies each port once per run (`PortClassifier`).
 *
 * A port is published only once it is classified, so the UI never flashes a
 * port as «other» while its probe is still in flight. A log-announced port
 * nothing HTTP answers on, and no scan has seen, is dropped: a URL printed by
 * a config dump is not a server.
 *
 * A published log port the latest scan does not see is asked whether it
 * still accepts connections. One that refuses closed while the command kept
 * running: it is hidden, a scan comes sooner in case it was only reloading,
 * and it is asked again on every scan until it accepts. A check that cannot
 * tell (a timeout, an unknown host) changes nothing. A port some scan saw
 * bound is asked whenever a scan misses it, since a scan can fail. One no
 * scan ever saw that accepts twice in a row lives outside the process tree,
 * like a container's port: it is not asked again, since some servers log
 * every connection.
 */
import { parseProcessId } from '../compound-id.js';
import type { DetectedPort } from '../domain-types.js';
import type { PortClassifier, PortState } from './http-probe.js';
import {
  detectLabel,
  extractLogPorts,
  type LocalHostNames,
} from './log-urls.js';
import type { ListenSocket } from './socket-parsers.js';

interface Announced {
  url: string;
  label: string | null;
}

interface RunPorts {
  startedAt: number | null;
  label: string | null;
  announced: Map<number, Announced>;
  /** Last scan: port → the host it is bound to. */
  bound: Map<number, string>;
  /** Ports some scan of this run saw bound: its process tree owns them. */
  seen: Set<number>;
  /** Unbound log ports that refused their last check: hidden. */
  closed: Set<number>;
  /** Unbound log ports → checks in a row they accepted. */
  accepted: Map<number, number>;
  /**
   * Log ports → the token of their check in flight, one at a time. A scan
   * that sees the port drops it: that check's answer is outdated.
   */
  checking: Map<number, object>;
}

export interface PortDetectionDeps {
  setPorts: (processId: string, ports: DetectedPort[]) => void;
  classifier: PortClassifier;
  hostNames: () => LocalHostNames;
  /** Scan soon: a command started or announced a new port. */
  nudge: () => void;
  /** Whether the port `processId` announced at `url` still accepts connections. */
  checkPort: (processId: string, url: string) => Promise<PortState>;
}

export interface PortDetection {
  onLog: (processId: string, line: string) => void;
  onState: (state: {
    id: string;
    status: string;
    startedAt: number | null;
  }) => void;
  onScan: (processId: string, sockets: readonly ListenSocket[]) => void;
}

/** Accepted checks in a row that mark a never-scanned port as outside. */
const OUTSIDE_TREE_CHECKS = 2;

const WILDCARD = new Set(['*', '0.0.0.0', '[::]', '::']);
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

function isCommand(processId: string): boolean {
  return parseProcessId(processId).kind === 'command';
}

function freshRun(startedAt: number | null): RunPorts {
  return {
    startedAt,
    label: null,
    announced: new Map(),
    bound: new Map(),
    seen: new Set(),
    closed: new Set(),
    accepted: new Map(),
    checking: new Map(),
  };
}

function originOf(url: string): string {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return url;
  }
}

export function createPortDetection(deps: PortDetectionDeps): PortDetection {
  const runs = new Map<string, RunPorts>();
  let names: LocalHostNames = { hostname: null, lanAddresses: [] };

  function reachable(host: string): boolean {
    const value = host.toLowerCase();
    if (WILDCARD.has(value)) return true;
    if (LOOPBACK.has(value)) return false;
    return (
      names.lanAddresses.includes(value) ||
      value === names.hostname?.toLowerCase()
    );
  }

  function socketUrl(host: string, port: number): string {
    const name = WILDCARD.has(host) ? 'localhost' : host;
    return `http://${name}:${port}/`;
  }

  function candidates(run: RunPorts): Map<number, Omit<DetectedPort, 'kind'>> {
    const found = new Map<number, Omit<DetectedPort, 'kind'>>();
    for (const [port, host] of run.bound)
      found.set(port, {
        port,
        url: socketUrl(host, port),
        source: 'socket',
        lanReachable: reachable(host),
      });
    for (const [port, hit] of run.announced) {
      // Refused its last check: closed while the command kept running.
      if (run.closed.has(port)) continue;
      const bound = run.bound.get(port);
      const host = new URL(hit.url).hostname;
      found.set(port, {
        port,
        url: hit.url,
        source: 'log',
        lanReachable: reachable(bound ?? host),
        ...(hit.label ? { label: hit.label } : {}),
      });
    }
    return found;
  }

  function publish(processId: string): void {
    const run = runs.get(processId);
    if (!run) return;
    const ports: DetectedPort[] = [];
    for (const candidate of candidates(run).values()) {
      const kind = deps.classifier.known(processId, candidate.port);
      if (kind === null) {
        void deps.classifier
          .kind(processId, candidate.port, originOf(candidate.url))
          .then(() => {
            if (runs.get(processId) === run) publish(processId);
          });
        continue;
      }
      const unconfirmed = !run.bound.has(candidate.port);
      if (kind === 'other' && candidate.source === 'log' && unconfirmed)
        continue;
      ports.push({ ...candidate, kind });
    }
    deps.setPorts(processId, ports);
  }

  /** Asks the published log ports the latest scan missed if they are open. */
  function checkUnbound(processId: string, run: RunPorts): void {
    for (const [port, hit] of run.announced) {
      const kind = deps.classifier.known(processId, port);
      if (kind === null || kind === 'other') continue;
      if (run.bound.has(port) || run.checking.has(port)) continue;
      const outside =
        !run.seen.has(port) &&
        (run.accepted.get(port) ?? 0) >= OUTSIDE_TREE_CHECKS;
      if (outside) continue;
      const token = {};
      run.checking.set(port, token);
      void deps.checkPort(processId, hit.url).then((state) => {
        // A scan that saw it since outranks this answer.
        if (run.checking.get(port) !== token) return;
        run.checking.delete(port);
        if (runs.get(processId) !== run || state === 'unknown') return;
        if (state === 'open') {
          run.accepted.set(port, (run.accepted.get(port) ?? 0) + 1);
          if (run.closed.delete(port)) publish(processId);
          return;
        }
        run.accepted.delete(port);
        if (run.closed.has(port)) return;
        run.closed.add(port);
        publish(processId);
        // Back sooner if it was only reloading.
        deps.nudge();
      });
    }
  }

  return {
    onState(state) {
      if (!isCommand(state.id)) return;
      const current = runs.get(state.id);
      // On its way out it still holds its ports: kept until it is gone.
      if (state.status === 'stopping') return;
      if (state.status !== 'running') {
        if (!current) return;
        runs.delete(state.id);
        deps.classifier.forget(state.id);
        deps.setPorts(state.id, []);
        return;
      }
      if (current && current.startedAt === state.startedAt) return;
      deps.classifier.forget(state.id);
      names = deps.hostNames();
      runs.set(state.id, freshRun(state.startedAt));
      deps.setPorts(state.id, []);
      deps.nudge();
    },
    onLog(processId, line) {
      const run = runs.get(processId);
      if (!run) return;
      run.label = detectLabel(line) ?? run.label;
      let added = false;
      for (const hit of extractLogPorts(line, names)) {
        if (run.announced.has(hit.port)) continue;
        run.announced.set(hit.port, { url: hit.url, label: run.label });
        added = true;
      }
      if (!added) return;
      publish(processId);
      deps.nudge();
    },
    onScan(processId, sockets) {
      const run = runs.get(processId);
      if (!run) return;
      const bound = new Map<number, string>();
      for (const socket of sockets) {
        const previous = bound.get(socket.port);
        // The widest bind wins: `*:3000` next to `127.0.0.1:3000` is reachable.
        if (!previous || reachable(socket.host))
          bound.set(socket.port, socket.host);
      }
      run.bound = bound;
      for (const port of bound.keys()) {
        run.seen.add(port);
        run.closed.delete(port);
        run.accepted.delete(port);
        run.checking.delete(port);
      }
      publish(processId);
      checkUnbound(processId, run);
    },
  };
}
