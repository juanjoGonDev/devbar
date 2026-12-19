import path from 'node:path';
import type {
  AskCommandResult,
  AskCommandState,
} from '../../ipc-contract/mcp-api.js';

export interface AskCommandDeps {
  platform: NodeJS.Platform;
  userHome: string;
  binDir: string;
  loginPath(): string;
  readFile(file: string): string | null;
  writeFile(file: string, content: string, mode: number): void;
  removeFile(file: string): void;
  mkdir(dir: string): void;
  powershell(script: string, env: Record<string, string>): Promise<string>;
}

export interface AskCommand {
  status(): Promise<AskCommandState>;
  install(): Promise<AskCommandResult>;
  uninstall(): Promise<AskCommandResult>;
}

const MARK = '# devbar-ask-shim';
const SHIM_MODE = 0o755;

const READ_USER_PATH = [
  "$key = Get-Item -LiteralPath 'HKCU:\\Environment'",
  "[string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
].join('; ');

const WRITE_USER_PATH = [
  '$dir = $env:DEVBAR_ASK_BIN',
  "$key = Get-Item -LiteralPath 'HKCU:\\Environment'",
  "$current = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "$parts = @($current -split ';' | Where-Object { $_ -ne '' -and $_.TrimEnd('\\') -ne $dir.TrimEnd('\\') })",
  "if ($env:DEVBAR_ASK_ADD -eq '1') { $parts += $dir }",
  "Set-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'Path' -Type ExpandString -Value ($parts -join ';')",
  "[Environment]::SetEnvironmentVariable('DEVBAR_ASK_REFRESH', '1', 'User')",
  "[Environment]::SetEnvironmentVariable('DEVBAR_ASK_REFRESH', $null, 'User')",
].join('; ');

const posixQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

function samePathEntry(platform: NodeJS.Platform, a: string, b: string) {
  const clean = (value: string) => value.replace(/[\\/]+$/u, '');
  return platform === 'win32'
    ? clean(a).toLowerCase() === clean(b).toLowerCase()
    : clean(a) === clean(b);
}

export function pathHas(
  platform: NodeJS.Platform,
  pathValue: string,
  dir: string,
): boolean {
  const delimiter = platform === 'win32' ? ';' : ':';
  return pathValue
    .split(delimiter)
    .some((entry) => entry !== '' && samePathEntry(platform, entry, dir));
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createAskCommand(deps: AskCommandDeps): AskCommand {
  const windows = deps.platform === 'win32';
  const userBin = path.posix.join(deps.userHome, '.local', 'bin');
  const location = windows ? deps.binDir : path.posix.join(userBin, 'devbar');
  const target = path.posix.join(deps.binDir, 'devbar');

  const status = async (): Promise<AskCommandState> => {
    if (windows) {
      const userPath = await deps
        .powershell(READ_USER_PATH, {})
        .catch(() => '');
      const installed = pathHas('win32', userPath.trim(), deps.binDir);
      return { installed, location, inPath: installed };
    }
    const content = deps.readFile(location);
    return {
      installed: content !== null && content.includes(MARK),
      location,
      inPath: pathHas(deps.platform, deps.loginPath(), userBin),
    };
  };

  const writeWindowsPath = async (add: boolean): Promise<AskCommandResult> => {
    try {
      await deps.powershell(WRITE_USER_PATH, {
        DEVBAR_ASK_BIN: deps.binDir,
        DEVBAR_ASK_ADD: add ? '1' : '0',
      });
      return { ok: true, state: await status() };
    } catch (error) {
      return {
        ok: false,
        error: `No se pudo cambiar el PATH: ${message(error)}`,
      };
    }
  };

  return {
    status,
    install: async () => {
      if (windows) return writeWindowsPath(true);
      const existing = deps.readFile(location);
      if (existing !== null && !existing.includes(MARK))
        return {
          ok: false,
          error: `Ya hay otro programa en ${location}; no lo sustituyo.`,
        };
      try {
        deps.mkdir(userBin);
        deps.writeFile(
          location,
          ['#!/bin/sh', MARK, `exec ${posixQuote(target)} "$@"`, ''].join('\n'),
          SHIM_MODE,
        );
        return { ok: true, state: await status() };
      } catch (error) {
        return { ok: false, error: `No se pudo instalar: ${message(error)}` };
      }
    },
    uninstall: async () => {
      if (windows) return writeWindowsPath(false);
      const existing = deps.readFile(location);
      if (existing === null || !existing.includes(MARK))
        return { ok: true, state: await status() };
      try {
        deps.removeFile(location);
        return { ok: true, state: await status() };
      } catch (error) {
        return { ok: false, error: `No se pudo quitar: ${message(error)}` };
      }
    },
  };
}
