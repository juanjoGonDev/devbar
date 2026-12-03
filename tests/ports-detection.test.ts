import { describe, expect, it, vi } from 'vitest';
import type { DetectedPort } from '../src/domain-types.js';
import {
  createPortClassifier,
  type PortKind,
  type PortState,
} from '../src/ports/http-probe.js';
import { createPortDetection } from '../src/ports/port-detection.js';

const ID = 'cmd:g:front';

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(kinds: Record<string, PortKind> = {}) {
  const published = new Map<string, DetectedPort[]>();
  const probe = vi.fn((url: string) => Promise.resolve(kinds[url] ?? 'other'));
  const nudge = vi.fn();
  /** Ports that refuse connections, or whose check cannot tell. */
  const closed = new Set<number>();
  const unknown = new Set<number>();
  const checkPort = vi.fn((_id: string, url: string): Promise<PortState> => {
    const port = Number(new URL(url).port);
    if (unknown.has(port)) return Promise.resolve('unknown');
    return Promise.resolve(closed.has(port) ? 'closed' : 'open');
  });
  const detection = createPortDetection({
    setPorts: (id, ports) => published.set(id, ports),
    classifier: createPortClassifier(probe),
    hostNames: () => ({ hostname: 'mbp', lanAddresses: ['192.168.1.20'] }),
    nudge,
    checkPort,
  });
  const start = (startedAt = 1): void =>
    detection.onState({ id: ID, status: 'running', startedAt });
  return {
    detection,
    published,
    probe,
    nudge,
    start,
    closed,
    unknown,
    checkPort,
  };
}

describe('src/ports/port-detection.ts', () => {
  it('publishes a log-announced web port with its tool label once probed', async () => {
    const { detection, published, nudge, start } = setup({
      'http://localhost:5173/': 'web',
    });
    start();
    expect(nudge).toHaveBeenCalledOnce();
    detection.onLog(ID, '  VITE v5.2.0  ready in 312 ms');
    detection.onLog(ID, '  ➜  Local:   http://localhost:5173/');
    expect(nudge).toHaveBeenCalledTimes(2);
    await flush();
    expect(published.get(ID)).toEqual([
      {
        port: 5173,
        url: 'http://localhost:5173/',
        kind: 'web',
        source: 'log',
        label: 'Vite',
        lanReachable: false,
      },
    ]);
  });

  it('marks a log port reachable once a scan shows it bound to every interface', async () => {
    const { detection, published, start } = setup({
      'http://localhost:3000/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:3000');
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    expect(published.get(ID)?.[0]).toMatchObject({
      port: 3000,
      source: 'log',
      lanReachable: true,
    });
  });

  it('publishes socket-only ports with their kind, primary web first', async () => {
    const { detection, published, start } = setup({
      'http://localhost:8080/': 'web',
      'http://127.0.0.1:9000/': 'http',
    });
    start();
    detection.onScan(ID, [
      { pid: 1, host: '0.0.0.0', port: 5432 },
      { pid: 1, host: '127.0.0.1', port: 9000 },
      { pid: 2, host: '0.0.0.0', port: 8080 },
      { pid: 2, host: '127.0.0.1', port: 8080 },
    ]);
    await flush();
    const ports = published.get(ID) ?? [];
    // The registry sorts; here the classified set is what matters.
    expect(
      ports.map((p) => [p.port, p.kind, p.source, p.lanReachable]).sort(),
    ).toEqual([
      [5432, 'other', 'socket', true],
      [8080, 'web', 'socket', true],
      [9000, 'http', 'socket', false],
    ]);
  });

  it('drops a log URL nothing HTTP answers on and no scan has seen', async () => {
    const { detection, published, start } = setup();
    start();
    detection.onLog(ID, 'Proxy target: listening on port 4000');
    await flush();
    expect(published.get(ID)).toEqual([]);
  });

  it('drops the log ports that close while the command keeps running', async () => {
    const { detection, published, closed, start } = setup({
      'http://localhost:4200/': 'web',
      'http://localhost:9001/': 'http',
      'http://localhost:9002/': 'http',
    });
    start();
    detection.onLog(ID, 'Mock API: http://localhost:9001/');
    detection.onLog(ID, 'Seeder: http://localhost:9002/');
    detection.onLog(ID, 'Local: http://localhost:4200/');
    detection.onScan(ID, [
      { pid: 1, host: '127.0.0.1', port: 9001 },
      { pid: 1, host: '127.0.0.1', port: 4200 },
    ]);
    await flush();
    expect(published.get(ID)?.map((p) => p.port)).toHaveLength(3);
    // 9001 closed after a scan saw it; 9002 before any scan did.
    closed.add(9001).add(9002);
    detection.onScan(ID, [{ pid: 1, host: '127.0.0.1', port: 4200 }]);
    await flush();
    expect(published.get(ID)?.map((p) => p.port)).toEqual([4200]);
  });

  it('keeps a log port no scan sees while it still accepts connections', async () => {
    const { detection, published, checkPort, start } = setup({
      'http://localhost:8080/': 'web',
    });
    start();
    // Published by a container: the command's process tree never binds it.
    detection.onLog(ID, 'Local: http://localhost:8080/');
    await flush();
    detection.onScan(ID, []);
    await flush();
    expect(checkPort).toHaveBeenCalledWith(ID, 'http://localhost:8080/');
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 8080, source: 'log' }),
    ]);
  });

  it('keeps a log port a later scan finds again before its check answers', async () => {
    const { detection, published, closed, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    closed.add(4200);
    detection.onScan(ID, []);
    // Back up before the refusal arrives: that answer is stale.
    detection.onScan(ID, [{ pid: 1, host: '127.0.0.1', port: 4200 }]);
    await flush();
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 4200, source: 'log' }),
    ]);
  });

  it('shows a hidden log port again once it accepts connections', async () => {
    const { detection, published, closed, nudge, start } = setup({
      'http://localhost:8080/': 'web',
    });
    start();
    // Printed once; the container behind it restarts later.
    detection.onLog(ID, 'Local: http://localhost:8080/');
    await flush();
    const nudges = nudge.mock.calls.length;
    closed.add(8080);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([]);
    // It may only be reloading: the next scan comes sooner.
    expect(nudge).toHaveBeenCalledTimes(nudges + 1);
    closed.delete(8080);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 8080, source: 'log' }),
    ]);
  });

  it('shows a hidden log port again, as announced, once a scan finds it', async () => {
    const { detection, published, closed, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    closed.add(4200);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([]);
    detection.onScan(ID, [{ pid: 1, host: '127.0.0.1', port: 4200 }]);
    await flush();
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 4200, source: 'log' }),
    ]);
  });

  it('stops asking a port no scan saw once it accepts twice in a row', async () => {
    const { detection, checkPort, start } = setup({
      'http://localhost:8080/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:8080/');
    await flush();
    for (let i = 0; i < 4; i++) {
      detection.onScan(ID, []);
      await flush();
    }
    // Outside the process tree, and some servers log every connection.
    expect(checkPort).toHaveBeenCalledTimes(2);
  });

  it('hides a port no scan saw that accepted once and then closed', async () => {
    const { detection, published, closed, start } = setup({
      'http://localhost:9002/': 'http',
    });
    start();
    // Up after the scan's snapshot, gone before the next one.
    detection.onLog(ID, 'Seeder: http://localhost:9002/');
    await flush();
    detection.onScan(ID, []);
    await flush();
    closed.add(9002);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([]);
  });

  it('keeps asking a port a scan saw, however often it accepts while missed', async () => {
    const { detection, published, closed, checkPort, start } = setup({
      'http://localhost:9002/': 'http',
    });
    start();
    detection.onLog(ID, 'Seeder: http://localhost:9002/');
    detection.onScan(ID, [{ pid: 1, host: '127.0.0.1', port: 9002 }]);
    await flush();
    // Failed scans report nothing while it is still open.
    for (let i = 0; i < 3; i++) {
      detection.onScan(ID, []);
      await flush();
    }
    closed.add(9002);
    detection.onScan(ID, []);
    await flush();
    expect(checkPort).toHaveBeenCalledTimes(4);
    expect(published.get(ID)).toEqual([]);
  });

  it('leaves a hidden port hidden when its check cannot tell', async () => {
    const { detection, published, closed, unknown, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    closed.add(4200);
    detection.onScan(ID, []);
    await flush();
    // A timeout or an unknown host says nothing about the port.
    unknown.add(4200);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([]);
  });

  it('keeps a listed port listed when its check cannot tell', async () => {
    const { detection, published, unknown, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    unknown.add(4200);
    detection.onScan(ID, []);
    await flush();
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 4200, source: 'log' }),
    ]);
  });

  it('counts the accepted checks of a port no scan saw only in a row', async () => {
    const { detection, closed, checkPort, start } = setup({
      'http://localhost:9002/': 'http',
    });
    start();
    detection.onLog(ID, 'Seeder: http://localhost:9002/');
    await flush();
    // Accepts, refuses, then accepts twice: only then is it outside.
    for (const refuses of [false, true, false, false, false]) {
      if (refuses) closed.add(9002);
      else closed.delete(9002);
      detection.onScan(ID, []);
      await flush();
    }
    expect(checkPort).toHaveBeenCalledTimes(4);
  });

  it('keeps asking a port no scan saw while its checks cannot tell', async () => {
    const { detection, published, closed, unknown, checkPort, start } = setup({
      'http://localhost:9002/': 'http',
    });
    start();
    detection.onLog(ID, 'Seeder: http://localhost:9002/');
    await flush();
    unknown.add(9002);
    for (let i = 0; i < 3; i++) {
      detection.onScan(ID, []);
      await flush();
    }
    unknown.delete(9002);
    closed.add(9002);
    detection.onScan(ID, []);
    await flush();
    expect(checkPort).toHaveBeenCalledTimes(4);
    expect(published.get(ID)).toEqual([]);
  });

  it('ignores a refusal that a scan finding the port has outdated', async () => {
    const { detection, published, checkPort, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    let refuse = (_: PortState): void => {};
    checkPort.mockReturnValueOnce(
      new Promise<PortState>((resolve) => (refuse = resolve)),
    );
    // Asked while it reloads, back up for the next scan, missed again.
    detection.onScan(ID, []);
    detection.onScan(ID, [{ pid: 1, host: '127.0.0.1', port: 4200 }]);
    detection.onScan(ID, []);
    await flush();
    refuse('closed');
    await flush();
    expect(published.get(ID)).toEqual([
      expect.objectContaining({ port: 4200, source: 'log' }),
    ]);
  });

  it('never asks a port again while its check is in flight', async () => {
    const { detection, checkPort, start } = setup({
      'http://localhost:4200/': 'web',
    });
    start();
    detection.onLog(ID, 'Local: http://localhost:4200/');
    await flush();
    checkPort.mockReturnValueOnce(new Promise<PortState>(() => {}));
    detection.onScan(ID, []);
    detection.onScan(ID, []);
    await flush();
    expect(checkPort).toHaveBeenCalledOnce();
  });

  it('probes each port once per run and again after a restart', async () => {
    const { detection, probe, start } = setup({
      'http://localhost:3000/': 'web',
    });
    start(1);
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    expect(probe).toHaveBeenCalledOnce();
    start(2);
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('clears the ports when the command stops and ignores its late scans', async () => {
    const { detection, published, start } = setup({
      'http://localhost:3000/': 'web',
    });
    start();
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    detection.onState({ id: ID, status: 'stopped', startedAt: 1 });
    expect(published.get(ID)).toEqual([]);
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    expect(published.get(ID)).toEqual([]);
  });

  it('keeps the ports of a command still stopping, until it is gone', async () => {
    const { detection, published, start, probe } = setup({
      'http://localhost:3000/': 'web',
    });
    start();
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    const before = published.get(ID);
    expect(before).toHaveLength(1);
    const probes = probe.mock.calls.length;
    detection.onState({ id: ID, status: 'stopping', startedAt: 1 });
    expect(published.get(ID)).toBe(before);
    // Still the same run: a scan meanwhile probes nothing again.
    detection.onScan(ID, [{ pid: 1, host: '*', port: 3000 }]);
    await flush();
    expect(published.get(ID)).toEqual(before);
    expect(probe.mock.calls.length).toBe(probes);
    detection.onState({ id: ID, status: 'stopped', startedAt: 1 });
    expect(published.get(ID)).toEqual([]);
  });

  it('never tracks actions or pre-scripts', () => {
    const { detection, published, nudge } = setup();
    detection.onState({ id: 'act:g:seed', status: 'running', startedAt: 1 });
    detection.onLog('act:g:seed', 'listening on port 3000');
    expect(nudge).not.toHaveBeenCalled();
    expect(published.size).toBe(0);
  });
});
