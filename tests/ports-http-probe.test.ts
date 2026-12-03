import { EventEmitter } from 'node:events';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkPort,
  isCheckNoise,
  isProbeNoise,
  classifyResponse,
  createPortClassifier,
  responseForError,
  probePort,
  type HttpGet,
  type PortKind,
  type ProbeResponse,
} from '../src/ports/http-probe.js';

function answers(map: Record<string, ProbeResponse | null>): HttpGet & {
  mock: { calls: unknown[][] };
} {
  return vi.fn((url: string) => Promise.resolve(map[url] ?? null));
}

const html = (status = 200): ProbeResponse => ({
  status,
  contentType: 'text/html; charset=utf-8',
  location: null,
});

describe('src/ports/http-probe.ts', () => {
  describe('classifyResponse', () => {
    it.each<[string, ProbeResponse | null, PortKind]>([
      ['an HTML page', html(), 'web'],
      ['an HTML 404 (an SPA dev server without /)', html(404), 'web'],
      ['an HTML 401 login wall', html(401), 'web'],
      [
        'a JSON API',
        { status: 200, contentType: 'application/json', location: null },
        'http',
      ],
      [
        'an API 404 without a body type',
        { status: 404, contentType: null, location: null },
        'http',
      ],
      [
        'a redirect it could not follow',
        { status: 302, contentType: null, location: 'https://sso.example.com' },
        'web',
      ],
      ['nothing HTTP (Postgres, Redis, a timeout)', null, 'other'],
    ])('%s', (_name, response, kind) => {
      expect(classifyResponse(response)).toBe(kind);
    });
  });

  describe('probePort', () => {
    it('follows local redirects up to the page', async () => {
      const get = answers({
        'http://localhost:3000/': {
          status: 302,
          contentType: 'text/plain',
          location: '/login',
        },
        'http://localhost:3000/login': html(),
      });
      expect(await probePort('http://localhost:3000/', get)).toBe('web');
      expect(get.mock.calls.map((call) => call[0])).toEqual([
        'http://localhost:3000/',
        'http://localhost:3000/login',
      ]);
    });

    it('never follows a redirect off this machine', async () => {
      const get = answers({
        'http://localhost:3000/': {
          status: 302,
          contentType: null,
          location: 'https://accounts.example.com/',
        },
      });
      expect(await probePort('http://localhost:3000/', get)).toBe('web');
      expect(get.mock.calls).toHaveLength(1);
    });

    it('stops after three redirects', async () => {
      const loop: ProbeResponse = {
        status: 301,
        contentType: null,
        location: '/again',
      };
      const get = vi.fn(() => Promise.resolve(loop));
      await probePort('http://localhost:3000/', get);
      expect(get).toHaveBeenCalledTimes(4);
    });

    it('passes the 800 ms budget to each request', async () => {
      const get = vi.fn(() => Promise.resolve(null));
      expect(await probePort('http://localhost:5432/', get)).toBe('other');
      expect(get).toHaveBeenCalledWith('http://localhost:5432/', 800);
    });
  });

  describe('createPortClassifier', () => {
    it('probes a port once per process run, however often it is asked', async () => {
      const probe = vi.fn(() => Promise.resolve<PortKind>('web'));
      const classifier = createPortClassifier(probe);
      const [a, b] = await Promise.all([
        classifier.kind('cmd:g:a', 3000, 'http://localhost:3000/'),
        classifier.kind('cmd:g:a', 3000, 'http://localhost:3000/'),
      ]);
      expect([a, b]).toEqual(['web', 'web']);
      expect(probe).toHaveBeenCalledOnce();
      expect(classifier.known('cmd:g:a', 3000)).toBe('web');
    });

    it('probes again after the process restarts', async () => {
      const probe = vi
        .fn<(url: string) => Promise<PortKind>>()
        .mockResolvedValueOnce('http')
        .mockResolvedValueOnce('web');
      const classifier = createPortClassifier(probe);
      await classifier.kind('cmd:g:a', 3000, 'http://localhost:3000/');
      classifier.forget('cmd:g:a');
      expect(classifier.known('cmd:g:a', 3000)).toBeNull();
      expect(
        await classifier.kind('cmd:g:a', 3000, 'http://localhost:3000/'),
      ).toBe('web');
    });

    it('does not record a verdict that lands after the process was forgotten', async () => {
      let release: (kind: PortKind) => void = () => {};
      const classifier = createPortClassifier(
        () => new Promise((resolve) => (release = resolve)),
      );
      const verdict = classifier.kind(
        'cmd:g:a',
        3000,
        'http://localhost:3000/',
      );
      classifier.forget('cmd:g:a');
      release('web');
      await verdict;
      expect(classifier.known('cmd:g:a', 3000)).toBeNull();
    });

    it('reads a probe that throws as not HTTP', async () => {
      const classifier = createPortClassifier(() =>
        Promise.reject(new Error('boom')),
      );
      expect(await classifier.kind('cmd:g:a', 1, 'http://localhost:1/')).toBe(
        'other',
      );
    });
  });

  describe('isProbeNoise', () => {
    it.each([
      '[HTTP/ERR] 45225aab Handled error (NotFoundException) Cannot GET /',
      'NotFoundException: Cannot GET /',
      'GET / 404 1.204 ms - 139',
      '127.0.0.1 - - "GET / HTTP/1.1" 404 9',
      'http: TLS handshake error from 127.0.0.1:52144: EOF',
      'http: TLS handshake error from [::1]:52144: EOF',
    ])('reads %s as the echo of our probe or check', (line) => {
      expect(isProbeNoise(line)).toBe(true);
    });

    it.each([
      'ERROR: connection refused',
      'GET /api/users 500',
      'TypeError: Cannot read properties of undefined',
      'http: TLS handshake error from 192.168.1.50:52144: tls: bad certificate',
    ])("keeps %s as the service's own", (line) => {
      expect(isProbeNoise(line)).toBe(false);
    });
  });

  describe('isCheckNoise', () => {
    it.each([
      'http: TLS handshake error from 127.0.0.1:52144: EOF',
      'http: TLS handshake error from [::1]:52144: EOF',
    ])('reads %s as the echo of our bare connect', (line) => {
      expect(isCheckNoise(line)).toBe(true);
    });

    it.each([
      'GET / 404 1.204 ms - 139',
      'NotFoundException: Cannot GET /',
      'http: TLS handshake error from 192.168.1.50:52144: tls: bad certificate',
    ])("keeps %s as the service's own", (line) => {
      expect(isCheckNoise(line)).toBe(false);
    });
  });

  describe('responseForError', () => {
    it('reads an untrusted certificate as an HTTPS server, without trusting it', () => {
      for (const code of [
        'DEPTH_ZERO_SELF_SIGNED_CERT',
        'SELF_SIGNED_CERT_IN_CHAIN',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'CERT_HAS_EXPIRED',
        'ERR_TLS_CERT_ALTNAME_INVALID',
      ]) {
        const response = responseForError(
          Object.assign(new Error(code), { code }),
        );
        expect(classifyResponse(response), code).toBe('web');
      }
    });

    it('reads any other failure as nothing HTTP', () => {
      for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EPROTO', undefined]) {
        expect(
          responseForError(Object.assign(new Error('x'), { code })),
          String(code),
        ).toBeNull();
      }
    });
  });

  describe('checkPort', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    // `localhost` resolves to ::1 and 127.0.0.1: the listener answers on
    // one only, and once closed both refuse. Windows takes ~2 s per refusal.
    it.each(['127.0.0.1', 'localhost'])(
      'tells a listening port from one that refuses connections (%s)',
      async (host) => {
        const server = net.createServer();
        await new Promise<void>((resolve) =>
          server.listen(0, '127.0.0.1', resolve),
        );
        const { port } = server.address() as net.AddressInfo;
        const url = `http://${host}:${port}/`;
        expect(await checkPort(url)).toBe('open');
        await new Promise<void>((resolve) => server.close(() => resolve()));
        expect(await checkPort(url)).toBe('closed');
      },
      20_000,
    );

    it('cannot tell a port whose URL does not parse', async () => {
      expect(await checkPort('not a url')).toBe('unknown');
    });

    /** A connect that fails the way `failure` says, without a real socket. */
    function connectFailing(failure: (socket: EventEmitter) => void): void {
      vi.spyOn(net, 'connect').mockImplementation(() => {
        const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
        setTimeout(() => failure(socket), 0);
        return socket as unknown as net.Socket;
      });
    }

    const error = (code: string): Error =>
      Object.assign(new Error(code), { code });

    it.each([
      ['a timeout', (s: EventEmitter) => s.emit('timeout')],
      [
        'an unknown host',
        (s: EventEmitter) => s.emit('error', error('ENOTFOUND')),
      ],
      [
        'one address refusing while another times out',
        (s: EventEmitter) =>
          s.emit(
            'error',
            new AggregateError([error('ECONNREFUSED'), error('ETIMEDOUT')]),
          ),
      ],
    ])('cannot tell a port after %s', async (_, failure) => {
      connectFailing(failure);
      expect(await checkPort('http://localhost:4200/')).toBe('unknown');
    });

    it('reads a refusal from every address as closed', async () => {
      connectFailing((s) =>
        s.emit(
          'error',
          new AggregateError([error('ECONNREFUSED'), error('ECONNREFUSED')]),
        ),
      );
      expect(await checkPort('http://localhost:4200/')).toBe('closed');
    });
  });
});
