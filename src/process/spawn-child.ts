import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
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

const POSIX_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'mksh']);

export function withoutJobControl(spec: { file: string; args: string[] }): {
  file: string;
  args: string[];
} {
  const shell = path.basename(spec.file);
  const prefix = POSIX_SHELLS.has(shell)
    ? 'set +m; '
    : shell === 'fish'
      ? 'status job-control none; '
      : '';
  const last = spec.args.at(-1);
  if (!prefix || last === undefined) return spec;
  return { file: spec.file, args: [...spec.args.slice(0, -1), prefix + last] };
}

function startPty(
  pty: PtyModule,
  spec: { file: string; args: string[] },
  options: { cwd: string; env: NodeJS.ProcessEnv },
): SpawnedChild | null {
  try {
    const child = spawnPty(pty, isWin ? spec : withoutJobControl(spec), {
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
  } catch {
    return null;
  }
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
  const started = pty ? startPty(pty, spec, options) : null;
  if (started) return started;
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
