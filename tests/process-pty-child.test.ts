import { constants } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  CTRL_C,
  isPtyChild,
  PtyChild,
  spawnPty,
} from '../src/process/pty-child.js';
import {
  loadPty,
  resetPtyCache,
  unpackedPath,
} from '../src/process/pty-loader.js';
import { markStop } from '../src/process/spawn.js';
import { fakePtyModule } from './helpers/fake-pty.js';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function child() {
  const module = fakePtyModule();
  const spawned = spawnPty(
    module,
    { file: '/bin/sh', args: ['-ic', 'pnpm dev'] },
    {
      cwd: '/repo',
      env: { TERM: 'dumb', PATH: '/bin', EMPTY: undefined },
      windows: false,
    },
  );
  const pty = module.spawned[0];
  if (!pty) throw new Error('nothing spawned');
  return { spawned, pty };
}

describe('src/process/pty-child.ts', () => {
  it('reads the pid a Windows terminal only learns once it connects', () => {
    const { spawned, pty } = child();
    const late = pty as unknown as { pid: number };
    late.pid = 0;
    const seen: number[] = [];
    spawned.whenPid((pid) => seen.push(pid));
    pty.emit('booting');
    expect(spawned.pid).toBe(0);
    late.pid = 4242;
    pty.emit('ready');
    pty.emit('more');
    expect(spawned.pid).toBe(4242);
    expect(seen).toEqual([4242]);
    spawned.whenPid((pid) => seen.push(pid + 1));
    expect(seen).toEqual([4242, 4243]);
  });

  it('remembers a stop asked before the pid was known, under the real pid', () => {
    const { spawned, pty } = child();
    const late = pty as unknown as { pid: number };
    late.pid = 0;
    const asked = new Set<number>();
    markStop(asked, spawned);
    expect(asked.size).toBe(0);
    late.pid = 77;
    pty.emit('ready');
    expect([...asked]).toEqual([77]);
  });

  it('spawns a colour terminal with the given folder and environment', () => {
    const { spawned, pty } = child();
    expect(isPtyChild(spawned)).toBe(true);
    expect(spawned.pid).toBe(pty.pid);
    expect(pty.file).toBe('/bin/sh');
    expect(pty.args).toEqual(['-ic', 'pnpm dev']);
    expect(pty.options).toMatchObject({
      name: 'xterm-256color',
      cwd: '/repo',
      cols: 120,
      rows: 30,
    });
    expect(pty.options.env).toEqual({
      TERM: 'xterm-256color',
      PATH: '/bin',
      COLORTERM: 'truecolor',
      PAGER: 'cat',
      GIT_PAGER: 'cat',
      SYSTEMD_PAGER: 'cat',
    });
  });

  it('keeps a pager the user chose', () => {
    const module = fakePtyModule();
    spawnPty(
      module,
      { file: '/bin/sh', args: ['-ic', 'git log'] },
      { cwd: '/', env: { GIT_PAGER: 'less' }, windows: false },
    );
    expect(module.spawned[0]?.options.env).toMatchObject({
      GIT_PAGER: 'less',
      PAGER: 'cat',
    });
  });

  it('hands Windows the command line as one string', () => {
    const module = fakePtyModule();
    spawnPty(
      module,
      { file: 'cmd.exe', args: ['/d', '/s', '/c', '"pnpm dev"'] },
      { cwd: 'C:\\r', env: {}, windows: true },
    );
    expect(module.spawned[0]?.args).toBe('/d /s /c "pnpm dev"');
    expect(module.spawned[0]?.options.env).toEqual({
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      GIT_PAGER: 'cat',
    });
  });

  it('streams what the terminal prints to stdout and to raw listeners', async () => {
    const { spawned, pty } = child();
    const raw: string[] = [];
    const stop = spawned.onRaw((d) => raw.push(d));
    let out = '';
    spawned.stdout.on('data', (d: Buffer) => (out += d.toString()));
    pty.emit('hola\r\n');
    stop();
    pty.emit('adiós');
    await tick();
    expect(out).toBe('hola\r\nadiós');
    expect(raw).toEqual(['hola\r\n']);
  });

  it('writes keys and Ctrl+C while it runs, and nothing once it ended', async () => {
    const { spawned, pty } = child();
    spawned.stdin.write('y\r');
    expect(spawned.write('\x1b[A')).toBe(true);
    spawned.interrupt();
    expect(pty.written).toEqual(['y\r', '\x1b[A', CTRL_C]);
    pty.exit(0);
    expect(spawned.write('late')).toBe(false);
    spawned.stdin.write('late');
    spawned.resize(10, 10);
    await tick();
    expect(pty.written).toHaveLength(3);
    expect(pty.sizes).toEqual([]);
  });

  it('answers cmd.exe «Terminate batch job» after a Windows Ctrl+C, once', () => {
    const module = fakePtyModule();
    const spawned = spawnPty(
      module,
      { file: 'cmd.exe', args: ['/d', '/s', '/c', '"pnpm dev"'] },
      { cwd: 'C:\\r', env: {}, windows: true },
    );
    const pty = module.spawned[0];
    if (!pty) throw new Error('nothing spawned');
    spawned.interrupt();
    pty.emit('^C¿Desea terminar el trabajo por lotes ');
    pty.emit('(S/N)? \x1b[?25h');
    pty.emit('(S/N)? ');
    expect(pty.written).toEqual([CTRL_C, 'S\r']);
    expect(spawned.kill('SIGTERM')).toBe(true);
    expect(pty.killed).toEqual([undefined]);
  });

  it('answers the batch prompt where the language puts a space before «?»', () => {
    const module = fakePtyModule();
    const spawned = spawnPty(
      module,
      { file: 'cmd.exe', args: ['/d', '/s', '/c', '"pnpm dev"'] },
      { cwd: 'C:\\r', env: {}, windows: true },
    );
    spawned.interrupt();
    module.spawned[0]?.emit('Terminer le programme de commandes (O/N) ? ');
    expect(module.spawned[0]?.written).toEqual([CTRL_C, 'O\r']);
  });

  it('never answers a batch prompt on POSIX', () => {
    const { spawned, pty } = child();
    spawned.interrupt();
    pty.emit('Terminate batch job (Y/N)? ');
    expect(pty.written).toEqual([CTRL_C]);
  });

  it('reports an exit code, then closes its streams and itself', async () => {
    const { spawned, pty } = child();
    const events: string[] = [];
    spawned.on('exit', (code: number | null, signal: string | null) =>
      events.push(`exit:${String(code)}:${String(signal)}`),
    );
    spawned.on('close', () => events.push('close'));
    spawned.stdout.on('end', () => events.push('stdout-end'));
    spawned.stdout.resume();
    pty.exit(3);
    await tick();
    await tick();
    expect(spawned.exitCode).toBe(3);
    expect(events).toEqual(['exit:3:null', 'stdout-end', 'close']);
  });

  it('reports a signal by name', () => {
    const { spawned, pty } = child();
    pty.exit(0, constants.signals.SIGTERM);
    expect(spawned.signalCode).toBe('SIGTERM');
    expect(spawned.exitCode).toBeNull();
  });

  it('passes the signal to the terminal and keeps sizes sane', () => {
    const { spawned, pty } = child();
    expect(spawned.kill('SIGINT')).toBe(true);
    spawned.resize(0, 0);
    expect(pty.killed).toEqual(['SIGINT']);
    expect(pty.sizes).toEqual([[2, 1]]);
  });

  it('answers false when the terminal refuses a kill', () => {
    const module = fakePtyModule();
    const spawned = new PtyChild({
      ...module.spawn('/bin/sh', [], {
        name: 'x',
        cols: 1,
        rows: 1,
        cwd: '/',
        env: {},
      }),
      kill: () => {
        throw new Error('gone');
      },
      resize: () => {
        throw new Error('gone');
      },
    });
    expect(spawned.kill()).toBe(false);
    expect(() => spawned.resize(10, 10)).not.toThrow();
  });
});

describe('src/process/pty-loader.ts', () => {
  it('loads the module once, and answers null when it is missing or broken', () => {
    resetPtyCache();
    const module = fakePtyModule();
    let loads = 0;
    const load = () => {
      loads += 1;
      return module;
    };
    expect(loadPty(load)).toBe(module);
    expect(loadPty(load)).toBe(module);
    expect(loads).toBe(1);
    resetPtyCache();
    expect(
      loadPty(() => {
        throw new Error('not installed');
      }),
    ).toBeNull();
    resetPtyCache();
    expect(loadPty(() => ({}))).toBeNull();
    resetPtyCache();
  });

  it('loads node-pty from outside the asar, where its worker can start', () => {
    expect(
      unpackedPath(
        'C:\\D\\resources\\app.asar\\node_modules\\node-pty\\lib\\index.js',
      ),
    ).toBe(
      'C:\\D\\resources\\app.asar.unpacked\\node_modules\\node-pty\\lib\\index.js',
    );
    expect(unpackedPath('/opt/D/resources/app.asar/node_modules/x.js')).toBe(
      '/opt/D/resources/app.asar.unpacked/node_modules/x.js',
    );
    expect(unpackedPath('/repo/node_modules/node-pty/lib/index.js')).toBe(
      '/repo/node_modules/node-pty/lib/index.js',
    );
  });
});
