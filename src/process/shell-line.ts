import { spawn, type ChildProcess } from 'node:child_process';
import { isWin } from '../platform.js';
import { buildSpawnArgs } from './spawn.js';
import { isShellNoise } from './log-filters.js';
import { windowsTool } from '../path-helper.js';

const MAX_OUTPUT = 64 * 1024;

export interface ShellLineOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

export interface ShellLineResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  error: string | null;
}

export type ShellLineRunner = (
  line: string,
  options: ShellLineOptions,
) => Promise<ShellLineResult>;

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (isWin)
      spawn(
        windowsTool('taskkill.exe'),
        ['/pid', String(child.pid), '/T', '/F'],
        {
          windowsHide: true,
          stdio: 'ignore',
        },
      );
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export const runShellLine: ShellLineRunner = (line, options) =>
  new Promise((resolve) => {
    const spec = buildSpawnArgs(line);
    let output = '';
    let timedOut = false;
    let settled = false;
    const finish = (
      result: Omit<ShellLineResult, 'output' | 'timedOut'>,
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, output, timedOut });
    };
    let child: ChildProcess;
    try {
      child = spawn(spec.file, spec.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: isWin,
        detached: !isWin,
      });
    } catch (error: unknown) {
      resolve({
        code: null,
        output: '',
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMs);
    const pending = { stdout: '', stderr: '' };
    const emit = (entry: string, stream: 'stdout' | 'stderr'): void => {
      if (entry.trim() && !isShellNoise(entry)) options.onLine?.(entry, stream);
    };
    const read = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stream === 'stdout' && output.length < MAX_OUTPUT)
        output += text.slice(0, MAX_OUTPUT - output.length);
      const lines = (pending[stream] + text).split(/\r?\n/);
      pending[stream] = lines.pop() ?? '';
      for (const entry of lines) emit(entry, stream);
    };
    child.stdout?.on('data', read('stdout'));
    child.stderr?.on('data', read('stderr'));
    child.on('error', (error) => finish({ code: null, error: error.message }));
    child.on('close', (code) => {
      emit(pending.stdout, 'stdout');
      emit(pending.stderr, 'stderr');
      finish({ code, error: null });
    });
  });

export function checkPassed(
  result: ShellLineResult,
  needsOutput: boolean,
): boolean {
  if (result.code !== 0 || result.timedOut) return false;
  return !needsOutput || result.output.trim() !== '';
}
