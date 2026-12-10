import { describe, expect, it } from 'vitest';
import { parseAskArgs } from '../src/ask/args.js';
import {
  askSocketPath,
  defaultAskHome,
  exitCodeFor,
  parseAskReply,
  parseAskRequest,
  readTokenFile,
  tokenFileContent,
} from '../src/ask/protocol.js';
import { isAskLaunch, isBridgeLaunch } from '../src/mcp/launch.js';
import { shimFiles } from '../src/main/ask/ask-shim.js';
import { prependPath } from '../src/process/spawn.js';

const request = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    devbarAsk: 1,
    token: 't',
    kind: 'confirm',
    title: '¿Borrar la caché?',
    pid: 42,
    cwd: '/repo',
    ...extra,
  });

describe('src/ask/args.ts', () => {
  it('reads a choice with its options, default, timeout and json', () => {
    expect(
      parseAskArgs([
        'ask',
        'choice',
        'Entorno',
        '--option',
        'dev',
        '--option',
        'prod',
        '--default',
        'dev',
        '--timeout',
        '30',
        '--json',
        '--from',
        'browser-recoder',
      ]),
    ).toEqual({
      ok: true,
      command: {
        kind: 'choice',
        title: 'Entorno',
        options: ['dev', 'prod'],
        default: 'dev',
        timeoutSecs: 30,
        json: true,
        from: 'browser-recoder',
      },
    });
  });

  it.each([
    [
      ['ask', 'choice', 'Entorno', '--option', 'dev'],
      'choice necesita al menos dos --option.',
    ],
    [
      [
        'ask',
        'choice',
        'E',
        '--option',
        'a',
        '--option',
        'b',
        '--default',
        'c',
      ],
      '--default debe ser una de las opciones.',
    ],
    [
      ['ask', 'confirm', '¿Sí?', '--default', 'yes'],
      '--default de confirm debe ser confirm o cancel.',
    ],
    [
      ['ask', 'text', 'Rama', '--timeout', '0'],
      '--timeout debe ser un entero entre 1 y 600.',
    ],
    [
      ['ask', 'text', 'Rama', '--timeout', '601'],
      '--timeout debe ser un entero entre 1 y 600.',
    ],
    [
      ['ask', 'text', 'Rama', '--option', 'x'],
      '--option solo vale para choice.',
    ],
    [['ask', 'text', 'Rama', '--nope'], 'Opción desconocida: --nope'],
    [['ask', 'text', 'Rama', '--default'], 'Falta el valor de --default.'],
    [['ask', 'text', '   '], 'La pregunta no puede estar vacía.'],
    [
      ['ask', 'text', 'Rama', '--placeholder', 'x'.repeat(201)],
      '--placeholder admite como mucho 200 caracteres.',
    ],
    [
      ['ask', 'text', 'Rama', '--default', 'x'.repeat(4001)],
      '--default admite como mucho 4000 caracteres.',
    ],
  ])('refuses %j', (argv, error) => {
    expect(parseAskArgs(argv)).toEqual({ ok: false, error });
  });

  it('prints the usage for an unknown verb, kind or extra positional', () => {
    for (const argv of [
      [],
      ['run'],
      ['ask', 'pick', 'x'],
      ['ask', 'text', 'a', 'b'],
    ]) {
      const parsed = parseAskArgs(argv);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? '' : parsed.error).toContain('Uso: devbar ask');
    }
  });
});

describe('src/ask/protocol.ts', () => {
  it('accepts a well formed request and drops one that breaks a rule', () => {
    expect(parseAskRequest(request())).toMatchObject({ kind: 'confirm' });
    expect(
      parseAskRequest(
        request({ kind: 'choice', options: ['a', 'b'], default: 'b' }),
      ),
    ).not.toBeNull();
    expect(
      parseAskRequest(request({ kind: 'choice', options: ['a'] })),
    ).toBeNull();
    expect(parseAskRequest(request({ options: ['a', 'b'] }))).toBeNull();
    expect(parseAskRequest(request({ default: 'maybe' }))).toBeNull();
    expect(parseAskRequest(request({ timeoutSecs: 1.5 }))).toBeNull();
    expect(parseAskRequest(request({ token: '' }))).toBeNull();
    expect(parseAskRequest(request({ title: 'x'.repeat(201) }))).toBeNull();
    expect(parseAskRequest('not json')).toBeNull();
    expect(parseAskRequest('[]')).toBeNull();
  });

  it('maps every outcome to its exit code', () => {
    const reply = (outcome: 'answered' | 'cancelled' | 'timeout') => ({
      outcome,
      answer: null,
      answeredBy: 'user' as const,
    });
    expect(exitCodeFor(reply('answered'))).toBe(0);
    expect(exitCodeFor(reply('cancelled'))).toBe(1);
    expect(exitCodeFor(reply('timeout'))).toBe(2);
    expect(exitCodeFor({ outcome: 'error', message: 'x' })).toBe(3);
  });

  it('reads only replies it understands', () => {
    expect(
      parseAskReply(
        '{"outcome":"answered","answer":"dev","answeredBy":"assistant"}',
      ),
    ).toEqual({
      outcome: 'answered',
      answer: 'dev',
      answeredBy: 'assistant',
    });
    expect(
      parseAskReply('{"outcome":"answered","answer":1,"answeredBy":"user"}'),
    ).toBeNull();
    expect(parseAskReply('{"outcome":"error","message":"no"}')).toEqual({
      outcome: 'error',
      message: 'no',
    });
    expect(
      parseAskReply('{"outcome":"error","message":"no","denied":true}'),
    ).toEqual({ outcome: 'error', message: 'no', denied: true });
  });

  it('finds DevBar’s ask folder on each system', () => {
    expect(defaultAskHome('darwin', {}, '/Users/ana')).toBe(
      '/Users/ana/Library/Application Support/DevBar/ask',
    );
    expect(
      defaultAskHome('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/ana'),
    ).toBe('/cfg/DevBar/ask');
    expect(
      defaultAskHome('linux', { XDG_CONFIG_HOME: 'rel' }, '/home/ana'),
    ).toBe('/home/ana/.config/DevBar/ask');
    expect(
      defaultAskHome(
        'win32',
        { APPDATA: 'C:\\Users\\ana\\AppData\\Roaming' },
        'C:\\Users\\ana',
      ),
    ).toBe('C:\\Users\\ana\\AppData\\Roaming\\DevBar\\ask');
  });

  it('uses a socket on POSIX and a pipe apart from MCP’s on Windows', () => {
    expect(askSocketPath('/home/ana/.config/DevBar/ask', 'linux')).toBe(
      '/home/ana/.config/DevBar/ask/devbar-ask.sock',
    );
    expect(askSocketPath('C:\\a', 'win32')).toMatch(
      /^\\\\\.\\pipe\\devbar-ask-[0-9a-f]{24}$/,
    );
  });

  it('keeps the random Windows pipe name next to the token, so no one can guess it', () => {
    const pipe = askSocketPath('C:\\a', 'win32', 'x'.repeat(43));
    const content = tokenFileContent('tok', pipe);
    expect(content).toBe(`tok\n${pipe}`);
    expect(readTokenFile(content, 'C:\\a', 'win32')).toEqual({
      token: 'tok',
      socketPath: pipe,
    });
    expect(readTokenFile('tok', 'C:\\a', 'win32')).toBeNull();
    expect(
      readTokenFile('tok\n\\\\.\\pipe\\other', 'C:\\a', 'win32'),
    ).toBeNull();
    const sock = askSocketPath('/h', 'linux');
    expect(tokenFileContent('tok', sock)).toBe('tok');
    expect(readTokenFile('tok\n', '/h', 'linux')).toEqual({
      token: 'tok',
      socketPath: sock,
    });
    expect(readTokenFile('  ', '/h', 'linux')).toBeNull();
  });
});

describe('src/main/ask/ask-shim.ts', () => {
  it('runs the ask script with DevBar’s binary in Node mode', () => {
    expect(
      shimFiles('linux', "/opt/Dev'Bar/devbar", '/opt/app/ask/cli.js'),
    ).toEqual([
      {
        name: 'devbar',
        content: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/opt/Dev'\\''Bar/devbar' '/opt/app/ask/cli.js' "$@"\n`,
      },
    ]);
    expect(
      shimFiles('win32', 'C:\\DevBar\\DevBar.exe', 'C:\\app\\ask\\cli.js'),
    ).toEqual([
      {
        name: 'devbar.cmd',
        content:
          '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\DevBar\\DevBar.exe" "C:\\app\\ask\\cli.js" %*\r\n',
      },
    ]);
  });

  it('tells an ask launch from a bridge launch', () => {
    expect(isAskLaunch(['devbar', '/app/build/src/ask/cli.js', 'ask'])).toBe(
      true,
    );
    expect(isBridgeLaunch(['devbar', '/app/build/src/ask/cli.js'])).toBe(false);
    expect(isAskLaunch(['electron', '.', 'C:\\app\\ask\\cli.js'], true)).toBe(
      true,
    );
  });
});

describe('prependPath in src/process/spawn.ts', () => {
  it('puts the folder first, keeping the key Windows uses', () => {
    expect(prependPath({ Path: 'C:\\bin' }, 'C:\\ask', ';')).toEqual({
      Path: 'C:\\ask;C:\\bin',
    });
    expect(prependPath({ PATH: '/usr/bin' }, '/ask', ':')).toEqual({
      PATH: '/ask:/usr/bin',
    });
    expect(prependPath({}, '/ask', ':')).toEqual({ PATH: '/ask' });
  });
});
