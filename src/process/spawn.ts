/**
 * How a service child process is launched and killed, per platform. Kept
 * apart from `ProcessManager` itself so every platform decision here is a
 * plain function a test can call on any runner (see
 * `tests/process-spawn.test.ts`, which re-imports it with a faked
 * `process.platform`).
 */
import {
  execFile,
  spawnSync,
  type StdioOptions,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import path from 'node:path';
import { isWin, userShell } from '../platform.js';
import { enhancedEnv, windowsTool } from '../path-helper.js';
import { materializeEnv } from '../groups-model.js';
import { holdProcess } from './windows-job.js';
import type { ResolvedTarget } from './state.js';
import type { SpawnExtras } from './spawn-origins.js';
import { isPtyChild } from './pty-child.js';

/**
 * The interpreter that runs a user command, per platform.
 *
 * POSIX uses the user's login shell in interactive-login mode (`-ic`) so the
 * same PATH / aliases / rc files their terminal sees apply. Windows has no
 * comparable login shell, so commands run through `cmd.exe /d /s /c`; the
 * environment has already been enriched by `enhancedEnv`.
 */
function spawnShellForPlatform(): {
  file: string;
  baseArgs: readonly string[];
} {
  if (isWin)
    return {
      file: process.env.ComSpec || 'cmd.exe',
      baseArgs: ['/d', '/s', '/c'],
    };
  return { file: userShell(), baseArgs: ['-ic'] };
}

/**
 * Compose the full argv for running `cmdline` under the platform shell.
 *
 * Windows: the `/c` payload is wrapped in one extra quote pair, exactly as
 * Node's own `shell: true` path does (`['/d','/s','/c','"'+command+'"']`).
 * `/s` makes cmd strip precisely that first/last quote pair and take the
 * rest VERBATIM, which is what lets a payload that itself begins and ends
 * with a quote (`"C:\Program Files\x.exe" arg`) survive intact. The wrap
 * only works together with `windowsVerbatimArguments` (see
 * serviceSpawnOptions): without it libuv would re-escape every inner `"`
 * as `\"` and cmd, which has no backslash escape, would hand those
 * backslashes straight to the child's CommandLineToArgvW as literal
 * quotes.
 */
export function buildSpawnArgs(cmdline: string): {
  file: string;
  args: string[];
  description: string;
} {
  const { file, baseArgs } = spawnShellForPlatform();
  const description = isWin
    ? `${file} /d /s /c "${cmdline}"`
    : `${file} -ic '${cmdline}'`;
  return {
    file,
    args: [...baseArgs, isWin ? `"${cmdline}"` : cmdline],
    description,
  };
}

/**
 * Per-platform spawn options for a service child process.
 *
 * POSIX: `detached` puts the service in its own process group (group
 * leader == the child's pid) so a stop can signal the whole tree — shell +
 * user command + whatever it spawned — with a single `kill(-pgid)`.
 *
 * Windows: a packaged GUI detaches from its launcher's console before
 * enabling isolated hidden service consoles. TTY alone cannot tell whether a
 * GUI may safely share a console. A Node CLI launched from a terminal keeps
 * sharing that terminal; a Node CLI without a TTY hides any console it creates.
 *
 * `windowsVerbatimArguments` is MANDATORY on win32 and is what makes the
 * quoting in parse-command.ts correct. Windows has no argv array: libuv
 * builds one command line string, and without this flag it runs
 * `quote_cmd_arg` over each argument — wrapping the `/c` payload and
 * backslash-escaping every `"` inside it as `\"`. `cmd.exe` has no
 * backslash escape, so those backslashes reach the child untouched and
 * `CommandLineToArgvW` reads `\"` as a LITERAL quote instead of the span
 * toggle the escaper emitted: `--title "My App"` would arrive as three
 * arguments (`--title`, `"My`, `App"`). Setting it hands libuv the line
 * verbatim, leaving cmd + CommandLineToArgvW as the only two parsers —
 * which is exactly the pair quoteWindowsArg is written against. Node's own
 * `shell: true` path sets the same flag for the same reason. Ignored on
 * POSIX, where the argv array is passed through as-is.
 */
export function serviceSpawnOptions(): {
  detached: boolean;
  windowsHide: boolean;
  windowsVerbatimArguments: boolean;
} {
  const isolatedWindowsConsole =
    process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE === '1';
  return {
    detached: !isWin,
    windowsHide: isolatedWindowsConsole || !process.stdout.isTTY,
    windowsVerbatimArguments: isWin,
  };
}

/**
 * A packaged Windows GUI has no console to show, but `windowsHide` alone
 * creates console children with CREATE_NO_WINDOW. An inherited NUL handle at
 * fd 3 suppresses that flag while SW_HIDE still hides the new console. The
 * app detaches from its launcher's console before enabling this mode, so the
 * service gets an isolated console that the Ctrl+C helper can target.
 */
export function serviceStdioOptions(isService: boolean): {
  stdio: StdioOptions;
  release(): void;
} {
  if (
    !isWin ||
    !isService ||
    process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE !== '1'
  )
    return { stdio: 'pipe', release: () => undefined };

  const nullFd = openSync('\\\\.\\NUL', 'r');
  return {
    stdio: ['pipe', 'pipe', 'pipe', nullFd],
    release: () => closeSync(nullFd),
  };
}

/**
 * The environment a service child receives.
 *
 * Only the CONFIGURED overrides go in: `enhancedEnv` spreads `process.env`
 * itself and then replaces PATH with the login shell's one. Re-spreading
 * `process.env` here put the inherited PATH back on top of that, so a
 * GUI-launched app (Finder, login item, autostart) handed its reduced PATH to
 * every service — the exact failure path-helper exists to prevent, invisible
 * under `pnpm start` from a terminal.
 *
 * A command always inherits its group's env; an action or pre-script only
 * does so when it opted in.
 */
export function prependPath(
  env: NodeJS.ProcessEnv,
  dir: string,
  delimiter: string,
): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  const current = key ? env[key] : undefined;
  return {
    ...env,
    [key ?? 'PATH']: current ? `${dir}${delimiter}${current}` : dir,
  };
}

export function resolveSpawnEnv(
  resolved: ResolvedTarget,
  extras: SpawnExtras = { env: {} },
): NodeJS.ProcessEnv {
  let env: NodeJS.ProcessEnv;
  if (resolved.kind === 'command')
    env = enhancedEnv({
      ...materializeEnv(resolved.group.env),
      ...materializeEnv(resolved.target.env),
    });
  else {
    const groupEnv = resolved.target.inheritGroupEnv
      ? materializeEnv(resolved.group.env)
      : {};
    env = enhancedEnv({ ...groupEnv, ...materializeEnv(resolved.target.env) });
  }
  delete env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE;
  const merged = { ...env, ...extras.env };
  return extras.pathDir
    ? prependPath(merged, extras.pathDir, path.delimiter)
    : merged;
}

/**
 * Signal the child's whole tree. Returns the error that made the attempt
 * impossible, or null when the kill was dispatched (which on Windows means
 * "the helpers were launched", not "the tree is gone" — they are
 * asynchronous, and a forced kill's failure is logged from its callback).
 *
 * Windows has no signals: SIGKILL is `taskkill /T /F`; anything else is a
 * Ctrl+C attempt when the service has its own console. Never race that
 * attempt with `taskkill /T`: even without `/F`, it ends the process tree.
 * The caller escalates to a forced tree/job kill only after the grace.
 */
export function killGroup(
  child: ChildProcessWithoutNullStreams | null,
  signal: NodeJS.Signals,
  /** The graceful stop reached the service (true), or could not (false). */
  onSent: (sent: boolean) => void = () => undefined,
): Error | null {
  if (isWin && isPtyChild(child) && signal !== 'SIGKILL') {
    child.interrupt();
    onSent(true);
    return null;
  }
  if (isWin && isPtyChild(child) && !child.pid)
    return child.kill() ? null : new Error('the terminal could not be ended');
  if (!child?.pid) return null;
  if (isWin) {
    if (signal === 'SIGKILL') {
      taskkilled.add(child);
      return forceKillTree(child.pid);
    }
    // An npm/pnpm `.cmd` service makes cmd.exe ask «Terminate batch job
    // (Y/N)?» on stdin after Ctrl+C: an ended stdin answers it with EOF
    // instead of leaving it waiting for the forced stop. Only once the
    // Ctrl+C attempt settled: an EOF before it could end the service early.
    return softKillTree(child.pid, (sent) => {
      child.stdin?.end();
      onSent(sent);
    });
  }
  try {
    process.kill(-child.pid, signal);
    onSent(true);
    return null;
  } catch {
    try {
      child.kill(signal);
      onSent(true);
      return null;
    } catch (error: unknown) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }
}

/**
 * Remembers that DevBar asked `child` to stop where its exit cannot say so:
 * on Windows, and in a terminal, whose shell reports an exit code instead of
 * the signal.
 */
export function markStop(
  asked: Set<number>,
  child: object & { pid?: number | undefined },
): void {
  if (isPtyChild(child) && !child.pid)
    return child.whenPid((pid) => asked.add(pid));
  if ((isWin || isPtyChild(child)) && child.pid) asked.add(child.pid);
}

const QUIET_SIGNALS: ReadonlySet<string> = new Set(['SIGINT', 'SIGHUP']);

export function afterOutput(
  child: object,
  stdout: NodeJS.ReadableStream & { readableEnded?: boolean },
  run: () => void,
): void {
  if (!isPtyChild(child) || stdout.readableEnded) return run();
  stdout.once('end', run);
}

/**
 * How a run's exit reads in its log and state. A stop DevBar asked for reads
 * as stopped; a signal from elsewhere (Ctrl+C typed in its terminal) reads by
 * name, and only a crash-like one counts as an error.
 */
export function exitReport(
  child: object,
  code: number | null,
  signal: NodeJS.Signals | null,
  killed: boolean,
): { line: string; level: 'error' | null; error: string | null } {
  if (killed)
    return { line: stopLabel(child, signal), level: null, error: null };
  if (code === null && signal) {
    const quiet = QUIET_SIGNALS.has(signal);
    return {
      line: `■ exited (${signal})`,
      level: quiet ? null : 'error',
      error: quiet ? null : `terminated by ${signal}`,
    };
  }
  const failed = code !== 0;
  return {
    line: `■ exited with code ${String(code)}`,
    level: failed ? 'error' : null,
    error: failed ? `exited with code ${String(code)}` : null,
  };
}

/** The services a forced `taskkill /F` was run on. */
const taskkilled = new WeakSet<object>();

/**
 * How a stopped service's exit reads in its log: by its signal (POSIX), by
 * the forced taskkill that ended it, or plainly — on Windows a Ctrl+C or the
 * service's job ends it with no signal, and no taskkill either.
 */
export function stopLabel(
  child: object,
  signal: NodeJS.Signals | null,
): string {
  if (signal) return `■ stopped (${signal})`;
  return taskkilled.has(child) ? '■ stopped (taskkill)' : '■ stopped';
}

/**
 * The Windows stop timeline. Its stdin is ended once the graceful attempt
 * settles; a service with its own console gets Ctrl+C from a helper, which
 * needs up to CTRL_C_HELPER_TIMEOUT_MS (4 s) to say it was sent. From then
 * (at once without a helper):
 *   0 s      the stop is done once the service's job (./windows-job.ts) is
 *            empty — every process it started — or, without a job, once
 *            its root exits;
 *   5 s      STOP_GRACE_MS: the job is terminated, all of it at once
 *            (without a job, a root still running gets `taskkill /T /F`);
 *   6.5 s    STOP_GIVE_UP_MS: stop() reports the failure.
 * A helper that fails or never says `sent` forces the stop at once. At most
 * 4 + 6.5 = 10.5 s: under the shutdown's 12 s `stopAllDeadlineMs`. POSIX
 * follows the same timers with SIGTERM, then SIGKILL.
 */
export const STOP_GRACE_MS = 5_000;
export const STOP_GIVE_UP_MS = 6_500;

/** taskkill's exit code when the process no longer exists. */
const TASKKILL_NOT_FOUND = 128;

/**
 * How long the forced stop at a Windows session end may hold the process:
 * well inside the few seconds Windows waits before ending it itself.
 */
const SESSION_END_BUDGET_MS = 3_500;

/**
 * The forced stop for the moment Windows ends the session (Electron ends
 * DevBar right after). No grace first: a blocked event loop could not run a
 * soft stop's Ctrl+C helper or stdin EOF anyway, so a logoff or shutdown on
 * Windows force-stops the services (only a quit or an update stops them
 * gracefully). Each root's `taskkill /T /F` runs synchronously while the
 * budget lasts; a tree it leaves no time for only gets its taskkill
 * dispatched, so nothing guarantees every tree stopped before Windows ends
 * DevBar. POSIX SIGKILL is delivered synchronously already.
 */
export function forceKillTrees(
  children: ReadonlyArray<ChildProcessWithoutNullStreams>,
  budgetMs = SESSION_END_BUDGET_MS,
  now: () => number = Date.now,
): void {
  const deadline = now() + budgetMs;
  for (const child of children) {
    if (!child.pid) {
      if (isPtyChild(child)) child.kill('SIGKILL');
      continue;
    }
    const left = deadline - now();
    if (!isWin || left <= 0) {
      killGroup(child, 'SIGKILL');
      continue;
    }
    taskkilled.add(child);
    try {
      const result = spawnSync(
        windowsTool('taskkill.exe'),
        ['/pid', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: left },
      );
      // 128: «process not found», the tree is already gone.
      const failure =
        result.error?.message ??
        (result.status !== 0 && result.status !== TASKKILL_NOT_FOUND
          ? `exit code ${String(result.status)}`
          : null);
      if (failure)
        console.error(
          `forced taskkill failed for pid ${String(child.pid)}: ${failure}`,
        );
    } catch {
      killGroup(child, 'SIGKILL'); // could not even wait: launch it anyway
    }
  }
}

/** No process groups on Windows: taskkill /T walks the whole tree. */
function forceKillTree(pid: number): Error | null {
  try {
    // Log the async failure: a swallowed taskkill error is the only way
    // stop() can reach its give-up, and without this line the give-up
    // would be unexplainable in the app log.
    execFile(
      windowsTool('taskkill.exe'),
      ['/pid', String(pid), '/T', '/F'],
      { windowsHide: true },
      (error) => {
        if (error)
          console.error(`taskkill failed for pid ${pid}: ${error.message}`);
      },
    );
    return null;
  } catch (error: unknown) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * The graceful stop: what a user's Ctrl+C would do, so a service can finish
 * what it is writing. Never launch `taskkill /T` here: it ends the tree even
 * without `/F`, racing the service's cleanup. The forced kill after the grace
 * period is what guarantees the stop.
 */
function softKillTree(
  pid: number,
  onSent: (sent: boolean) => void,
): Error | null {
  // Ctrl+C only for a service with a console of its own (a GUI-launched
  // DevBar hides each one's): one started from a terminal shares DevBar's,
  // where the event would also hit DevBar and the terminal itself.
  if (serviceSpawnOptions().windowsHide) sendCtrlC(pid, onSent);
  else onSent(true); // the service shares DevBar's console; only the wait remains
  return null;
}

/**
 * Launch the Ctrl+C helper; `onSent` says, once, whether it reported the
 * event raised — read as its `sent` line arrives, so a helper killed or
 * timed out after printing it still counts — or exited without saying so.
 * One that cannot even start is logged.
 */
function sendCtrlC(pid: number, onSent: (sent: boolean) => void): void {
  const launchFailed = (error: Error): void =>
    console.warn(`Ctrl+C helper for ${String(pid)} failed: ${error.message}`);
  // Held until the helper settles: the service's pid cannot go to another
  // process the helper would then attach to and Ctrl+C.
  const release = holdProcess(pid);
  let reported = false;
  const report = (sent: boolean): void => {
    if (reported) return;
    reported = true;
    onSent(sent);
  };
  try {
    const helper = execFile(
      windowsTool('powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', ctrlCScript(pid)],
      // Under the 5 s grace: never alive past the forced kill.
      { windowsHide: true, timeout: CTRL_C_HELPER_TIMEOUT_MS },
      (error, stdout, stderr) => {
        release?.();
        softKillHelpers.delete(pid);
        // A string code (ENOENT…) is a launch failure; an exit code is the
        // helper's own answer, refused when the console is already gone.
        if (typeof (error as NodeJS.ErrnoException | null)?.code === 'string')
          launchFailed(error as Error);
        else if (
          error &&
          !reported &&
          typeof (error as NodeJS.ErrnoException).code === 'number'
        )
          console.warn(
            `Ctrl+C helper for ${String(pid)} exited ${String(error.code)}: ${String(stderr || stdout || error.message).trim()}`,
          );
        report(false); // a no-op once `sent` arrived
      },
    );
    helper.stdout?.on('data', (chunk: Buffer | string) => {
      if (String(chunk).includes('sent')) report(true);
    });
    softKillHelpers.set(pid, helper);
  } catch (error: unknown) {
    release?.();
    launchFailed(error instanceof Error ? error : new Error(String(error)));
    report(false);
  }
}

/** How long the Ctrl+C helper may run to say it sent the event. */
const CTRL_C_HELPER_TIMEOUT_MS = 4_000;

/** The Ctrl+C helper of each service being stopped, by service pid. */
const softKillHelpers = new Map<number, { kill: () => boolean }>();

/**
 * The stop of `pid` settled: a Ctrl+C helper still running (PowerShell is
 * slow to start) has nothing left to do, and must not outlive it.
 */
export function releaseSoftKill(pid: number): void {
  softKillHelpers.get(pid)?.kill();
  softKillHelpers.delete(pid);
}

/**
 * Sends CTRL_C_EVENT to every process on `pid`'s console: the helper leaves
 * its own console, attaches to the service's, ignores the event itself and
 * raises it. Services are spawned without a new process group, so Ctrl+C
 * is not disabled for them.
 */
function ctrlCScript(pid: number): string {
  return [
    "Add-Type -Namespace DevBar -Name Console -MemberDefinition '",
    '[DllImport("kernel32.dll")] public static extern bool FreeConsole();',
    '[DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);',
    '[DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList([Out] uint[] pids, uint count);',
    '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);',
    '[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);',
    "';",
    '[DevBar.Console]::FreeConsole() | Out-Null;',
    `if (-not [DevBar.Console]::AttachConsole(${String(pid)})) { exit 1 };`,
    // CTRL_C_EVENT is broadcast to the whole console, not just the service.
    // Refuse to signal if DevBar or another unrelated process shares it.
    '$processes = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId;',
    '$tree = [System.Collections.Generic.HashSet[uint32]]::new();',
    `[void]$tree.Add([uint32]${String(pid)});`,
    '$changed = $true;',
    'while ($changed) {',
    '  $changed = $false;',
    '  foreach ($process in $processes) {',
    '    if ($tree.Contains([uint32]$process.ParentProcessId) -and $tree.Add([uint32]$process.ProcessId)) { $changed = $true }',
    '  }',
    '}',
    "$consolePids = New-Object 'System.UInt32[]' 256;",
    '$consoleCount = [DevBar.Console]::GetConsoleProcessList($consolePids, [uint32]$consolePids.Length);',
    'if ($consoleCount -eq 0 -or $consoleCount -gt $consolePids.Length) { exit 2 };',
    '$outside = @($consolePids[0..($consoleCount - 1)] | Where-Object { $_ -ne $PID -and -not $tree.Contains([uint32]$_) });',
    'if ($outside.Count -gt 0) { Write-Output ("shared-console:" + ($outside -join ",")); exit 2 };',
    '[DevBar.Console]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $true) | Out-Null;',
    'if (-not [DevBar.Console]::GenerateConsoleCtrlEvent(0, 0)) { exit 1 };',
    // The pipe DevBar reads: the grace starts from here, not from launch.
    "Write-Output 'sent';",
    'exit 0',
  ].join('\n');
}
