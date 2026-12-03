import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectedPort, LogEntry } from '../src/domain-types.js';
import {
  createPortClassifier,
  isCheckNoise,
  isProbeNoise,
  type PortState,
} from '../src/ports/http-probe.js';
import {
  attachPortDetection,
  type PortWiringOverrides,
} from '../src/main/port-wiring.js';

class FakeProcessManager extends EventEmitter {
  roots: Array<{ id: string; pid: number }> = [];
  muted: Array<{ id: string; until: number; matches: unknown }> = [];
  runningCommandRoots(): Array<{ id: string; pid: number }> {
    return this.roots;
  }
  probeNoise = {
    mute: (id: string, until: number, matches: (line: string) => boolean) => {
      this.muted.push({ id, until, matches });
    },
  };
}

const ID = 'cmd:g:api';

function log(
  line: string,
  stream: LogEntry['stream'] = 'stdout',
): {
  id: string;
  entry: LogEntry;
} {
  return { id: ID, entry: { ts: 0, stream, level: null, line } };
}

describe('src/main/port-wiring.ts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(extra: PortWiringOverrides = {}) {
    const pm = new FakeProcessManager();
    const published = new Map<string, DetectedPort[]>();
    const scan = vi.fn((roots: number[]) =>
      Promise.resolve(
        new Map(roots.map((pid) => [pid, [{ pid, host: '*', port: 8080 }]])),
      ),
    );
    attachPortDetection(
      pm,
      { setProcessPorts: (id, ports) => published.set(id, ports) },
      {
        scan,
        classifier: createPortClassifier(() => Promise.resolve('web')),
        ...extra,
      },
    );
    return { pm, published, scan };
  }

  it('scans ~1 s after a command starts and publishes what it listens on', async () => {
    const { pm, published, scan } = setup();
    pm.roots = [{ id: ID, pid: 42 }];
    pm.emit('change', { id: ID, status: 'running', startedAt: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(scan).toHaveBeenCalledWith([42]);
    expect(published.get(ID)).toEqual([
      {
        port: 8080,
        url: 'http://localhost:8080/',
        kind: 'web',
        source: 'socket',
        lanReachable: true,
      },
    ]);
  });

  it("feeds service output to the log parser but not DevBar's own lines", async () => {
    const { pm, published } = setup();
    pm.emit('change', { id: ID, status: 'running', startedAt: 1 });
    pm.emit('log', log('▶ start: zsh -ic "serve on port 9999"', 'sys'));
    pm.emit('log', log('Local: http://localhost:5173/'));
    await vi.advanceTimersByTimeAsync(0);
    expect(published.get(ID)?.map((p) => p.port)).toEqual([5173]);
  });

  it('does not scan while nothing runs', async () => {
    const { scan } = setup();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(scan).not.toHaveBeenCalled();
  });

  it("mutes the service's answer to the probe while it runs and a moment after", async () => {
    const { pm } = setup();
    pm.roots = [{ id: ID, pid: 42 }];
    pm.emit('change', { id: ID, status: 'running', startedAt: 1 });
    const now = Date.now();
    await vi.advanceTimersByTimeAsync(1000);

    expect(pm.muted.length).toBeGreaterThan(0);
    expect(
      pm.muted.every((m) => m.id === ID && m.matches === isProbeNoise),
    ).toBe(true);
    expect(pm.muted.at(-1)?.until).toBeGreaterThanOrEqual(now + 1000 + 3000);
  });

  it("mutes only a TLS server's answer to the open check", async () => {
    const checkPort = vi.fn(() => Promise.resolve<PortState>('open'));
    const { pm } = setup({ checkPort });
    pm.roots = [{ id: ID, pid: 42 }];
    pm.emit('change', { id: ID, status: 'running', startedAt: 1 });
    // Announced, but the scans only see 8080: every scan checks 5173.
    pm.emit('log', log('Local: http://localhost:5173/'));
    await vi.advanceTimersByTimeAsync(1000);
    pm.muted.length = 0;
    const now = Date.now();
    await vi.advanceTimersByTimeAsync(5000);

    expect(checkPort).toHaveBeenCalledTimes(2);
    expect(pm.muted.length).toBeGreaterThan(0);
    // A bare connect sends no request: only a TLS server's echo is muted.
    expect(
      pm.muted.every((m) => m.id === ID && m.matches === isCheckNoise),
    ).toBe(true);
    expect(pm.muted.at(-1)?.until).toBeGreaterThanOrEqual(now + 5000 + 3000);
  });

  it('never mutes the service after a check that reached nothing', async () => {
    const checkPort = vi.fn(() => Promise.resolve<PortState>('closed'));
    const { pm } = setup({ checkPort });
    pm.roots = [{ id: ID, pid: 42 }];
    pm.emit('change', { id: ID, status: 'running', startedAt: 1 });
    // Hidden once refused, and asked again on every scan.
    pm.emit('log', log('Local: http://localhost:5173/'));
    await vi.advanceTimersByTimeAsync(1000);
    pm.muted.length = 0;
    await vi.advanceTimersByTimeAsync(5000);

    expect(checkPort.mock.calls.length).toBeGreaterThan(1);
    expect(pm.muted).toEqual([]);
  });
});
