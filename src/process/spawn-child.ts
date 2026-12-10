import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { TerminalChoice } from '../domain-types.js';
import { isWin } from '../platform.js';
import { spawnPty, type PtyModule } from './pty-child.js';
import { serviceSpawnOptions, serviceStdioOptions } from './spawn.js';
import { sanitizedStream } from './terminal-text.js';

export type SpawnMode = 'pty' | 'pipe';

export interface SpawnedChild {
  child: ChildProcessWithoutNullStreams;
  mode: SpawnMode;
  stdout: Readable;
  stderr: Readable;
  fellBack: boolean;
}

export function wantedMode(
  choice: TerminalChoice | undefined,
  interactiveTerminal: boolean,
): SpawnMode {
  return choice ?? (interactiveTerminal ? 'pty' : 'pipe');
}

export function spawnChild(
  spec: { file: string; args: string[] },
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    isService: boolean;
    mode: SpawnMode;
    pty: () => PtyModule | null;
  },
): SpawnedChild {
  const pty = options.mode === 'pty' ? options.pty() : null;
  if (pty) {
    const child = spawnPty(pty, spec, {
      cwd: options.cwd,
      env: options.env,
      windows: isWin,
    }) as unknown as ChildProcessWithoutNullStreams;
    return {
      child,
      mode: 'pty',
      stdout: sanitizedStream(child.stdout),
      stderr: child.stderr,
      fellBack: false,
    };
  }
  const stdio = serviceStdioOptions(options.isService);
  try {
    const child = spawn(spec.file, spec.args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: stdio.stdio,
      ...serviceSpawnOptions(),
    }) as ChildProcessWithoutNullStreams;
    return {
      child,
      mode: 'pipe',
      stdout: child.stdout,
      stderr: child.stderr,
      fellBack: options.mode === 'pty',
    };
  } finally {
    stdio.release();
  }
}
