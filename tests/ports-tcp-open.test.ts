import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { tcpPortOpen } from '../src/ports/tcp-open.js';

function listen(): Promise<net.Server> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.destroy());
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

describe('src/ports/tcp-open.ts', () => {
  it('answers true for a port something listens on', async () => {
    const server = await listen();
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await tcpPortOpen(port)).toBe(true);
    } finally {
      server.close();
    }
  });

  it('answers false once nothing listens there', async () => {
    const server = await listen();
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    expect(await tcpPortOpen(port)).toBe(false);
  });
});
