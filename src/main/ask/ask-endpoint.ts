import { timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import {
  ASK_LIMITS,
  askSocketPath,
  askTokenPath,
  parseAskRequest,
  tokenFileContent,
  type AskReply,
} from '../../ask/protocol.js';
import type { ListeningServer } from '../mcp/socket-endpoint.js';
import type { AskService } from './ask-service.js';

export interface AskEndpointDeps {
  home: string;
  platform: NodeJS.Platform;
  service: AskService;
  createServer(onConnection: (socket: Duplex) => void): ListeningServer;
  probe(path: string): Promise<boolean>;
  writeToken(path: string, token: string): void;
  removeSocket(path: string): void;
  restrictSocket(path: string): void;
  newToken(): string;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface AskEndpoint {
  start(): Promise<void>;
  stop(): Promise<void>;
  socketPath: string;
}

const REQUEST_TIMEOUT_MS = 5000;
const INVALID =
  'Petición no válida. Ejecuta devbar ask sin argumentos para ver el uso.';
const DENIED = 'Token no válido: vuelve a lanzarlo desde DevBar o usa --home.';

function sameToken(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(socket: Duplex, reply: AskReply): void {
  if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n');
}

export function createAskEndpoint(deps: AskEndpointDeps): AskEndpoint {
  const socketPath = askSocketPath(
    deps.home,
    deps.platform,
    deps.platform === 'win32' ? deps.newToken() : undefined,
  );
  const tokenPath = askTokenPath(deps.home, deps.platform);
  const sockets = new Set<Duplex>();
  let server: ListeningServer | null = null;
  let external = '';

  const handle = (socket: Duplex, line: string): void => {
    const request = parseAskRequest(line);
    if (!request) {
      send(socket, { outcome: 'error', message: INVALID });
      return;
    }
    const token = sameToken(external, request.token) ? external : '';
    const call = deps.service.ask(request, token);
    if (!call) {
      send(socket, { outcome: 'error', message: DENIED, denied: true });
      return;
    }
    let answered = false;
    socket.once('close', () => {
      if (!answered) call.hangUp();
    });
    void call.reply.then((reply) => {
      answered = true;
      send(socket, reply);
    });
  };

  const accept = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let received = Buffer.alloc(0);
    const timer = deps.setTimer(() => socket.destroy(), REQUEST_TIMEOUT_MS);
    const onData = (chunk: Buffer): void => {
      received = Buffer.concat([received, chunk]);
      const newline = received.indexOf('\n');
      if (newline === -1) {
        if (received.length > ASK_LIMITS.line) {
          deps.clearTimer(timer);
          socket.destroy();
        }
        return;
      }
      socket.off('data', onData);
      deps.clearTimer(timer);
      handle(socket, received.subarray(0, newline).toString('utf8'));
    };
    socket.on('data', onData);
  };

  return {
    socketPath,
    start: async () => {
      if (server) return;
      if (deps.platform !== 'win32') {
        if (await deps.probe(socketPath))
          throw new Error('otra copia de DevBar ya lo tiene abierto');
        deps.removeSocket(socketPath);
      }
      external = deps.newToken();
      deps.writeToken(tokenPath, tokenFileContent(external, socketPath));
      const candidate = deps.createServer(accept);
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        candidate.on('error', onError);
        candidate.listen(socketPath, () => {
          candidate.off('error', onError);
          resolve();
        });
      });
      if (deps.platform !== 'win32') deps.restrictSocket(socketPath);
      server = candidate;
    },
    stop: async () => {
      const current = server;
      server = null;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      if (!current) return;
      await new Promise<void>((resolve) => current.close(() => resolve()));
      if (deps.platform !== 'win32') deps.removeSocket(socketPath);
    },
  };
}
