import net from 'node:net';

const TCP_PROBE_TIMEOUT_MS = 1000;

export function tcpPortOpen(
  port: number,
  timeoutMs = TCP_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({
      host: 'localhost',
      port,
      autoSelectFamily: true,
    });
    const done = (open: boolean): void => {
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export async function portAnswers(
  owned: readonly { port: number }[],
  wanted: number | undefined,
): Promise<boolean> {
  if (wanted === undefined) return owned.length > 0;
  return owned.some((p) => p.port === wanted) || tcpPortOpen(wanted);
}
