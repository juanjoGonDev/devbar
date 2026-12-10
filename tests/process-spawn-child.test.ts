import { describe, expect, it } from 'vitest';
import { spawnChild, withoutJobControl } from '../src/process/spawn-child.js';
import { PtyChild, type PtyModule } from '../src/process/pty-child.js';
import { afterOutput, exitReport } from '../src/process/spawn.js';
import { readLines } from '../src/process/line-splitter.js';
import { fakePtyModule, type FakePty } from './helpers/fake-pty.js';

const posix = process.platform !== 'win32';

describe('src/process/spawn-child.ts', () => {
  it('turns job control off for shells that support it', () => {
    expect(
      withoutJobControl({ file: '/bin/bash', args: ['-ic', 'a | b'] }),
    ).toEqual({ file: '/bin/bash', args: ['-ic', 'set +m; a | b'] });
    expect(
      withoutJobControl({ file: '/usr/bin/zsh', args: ['-ic', 'x'] }).args,
    ).toEqual(['-ic', 'set +m; x']);
    expect(
      withoutJobControl({ file: '/usr/bin/fish', args: ['-ic', 'x'] }).args,
    ).toEqual(['-ic', 'status job-control none; x']);
  });

  it('leaves unknown shells and empty argv untouched', () => {
    const nu = { file: '/usr/bin/nu', args: ['-ic', 'x'] };
    expect(withoutJobControl(nu)).toBe(nu);
    const bare = { file: '/bin/bash', args: [] };
    expect(withoutJobControl(bare)).toBe(bare);
  });

  it('hands the terminal the job-control prefix on POSIX', () => {
    const calls: { file: string; args: string[] | string }[] = [];
    const pty: PtyModule = {
      spawn: (file, args) => {
        calls.push({ file, args });
        return {
          pid: 1,
          onData: () => ({ dispose: () => undefined }),
          onExit: () => ({ dispose: () => undefined }),
          write: () => undefined,
          resize: () => undefined,
          kill: () => undefined,
        };
      },
    };
    const spawned = spawnChild(
      { file: '/bin/bash', args: ['-ic', 'echo hi'] },
      {
        cwd: process.cwd(),
        env: {},
        isService: true,
        mode: 'pty',
        pty: () => pty,
      },
    );
    expect(spawned).toMatchObject({ mode: 'pty', fellBack: false });
    expect(calls[0]?.args).toEqual(
      posix ? ['-ic', 'set +m; echo hi'] : '-ic echo hi',
    );
  });

  it('falls back to pipes when the terminal cannot start', async () => {
    const pty: PtyModule = {
      spawn: () => {
        throw new Error('no pty');
      },
    };
    const spawned = spawnChild(
      { file: process.execPath, args: ['-e', ''] },
      {
        cwd: process.cwd(),
        env: process.env,
        isService: true,
        mode: 'pty',
        pty: () => pty,
      },
    );
    expect(spawned).toMatchObject({ mode: 'pipe', fellBack: true });
    await new Promise((resolve) => spawned.child.once('close', resolve));
  });

  it('reads Ctrl+C typed in the terminal as an exit, not as a failure', () => {
    const child = {};
    expect(exitReport(child, null, 'SIGINT', false)).toEqual({
      line: '■ exited (SIGINT)',
      level: null,
      error: null,
    });
    expect(exitReport(child, null, 'SIGSEGV', false)).toEqual({
      line: '■ exited (SIGSEGV)',
      level: 'error',
      error: 'terminated by SIGSEGV',
    });
    expect(exitReport(child, 2, null, false)).toMatchObject({
      line: '■ exited with code 2',
      level: 'error',
    });
    expect(exitReport(child, 0, null, false).error).toBeNull();
    expect(exitReport(child, null, 'SIGTERM', true).line).toBe(
      '■ stopped (SIGTERM)',
    );
  });

  it('logs the last unterminated terminal output before the exit line', async () => {
    const pty = fakePtyModule().spawn('cmd', [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: '/',
      env: {},
    }) as FakePty;
    const child = new PtyChild(pty, true);
    const lines: string[] = [];
    readLines(child.stdout, (line) => lines.push(line));
    child.on('exit', () =>
      afterOutput(child, child.stdout, () => lines.push('■ stopped')),
    );
    pty.emit('tick\r\n^C');
    pty.exit(0);
    await new Promise((resolve) => child.once('close', resolve));
    expect(lines).toEqual(['tick', '^C', '■ stopped']);
  });
});
