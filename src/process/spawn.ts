/**
 * How a service child process is launched and killed, per platform. Kept
 * apart from `ProcessManager` itself so every platform decision here is a
 * plain function a test can call on any runner (see
 * `tests/process-spawn.test.ts`, which re-imports it with a faked
 * `process.platform`).
 */
import {
  execFile,
  execFileSync,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import {
  descendantsSince,
  parseProcessTable,
  WINDOWS_PID_TABLE_ARGS,
  type ProcessEntry,
} from '../ports/socket-parsers.js';
import { isWin, userShell } from '../platform.js';
import { enhancedEnv, windowsTool } from '../path-helper.js';
import { materializeEnv } from '../groups-model.js';
import type { ResolvedTarget } from './state.js';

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
 * Windows: stay attached. `windowsHide` is a CAPABILITY, not a constant:
 * - from a terminal (`pnpm start`) — no windowsHide: the service
 *   inherits that console, so Ctrl+C or closing the terminal window
 *   reaches the user's command directly. Forcing windowsHide here would
 *   leave every service alive (holding its port) after the app dies.
 * - from the packaged GUI — windowsHide: there is no console to show,
 *   and without it each spawned cmd.exe can flash a visible terminal
 *   window next to the taskbar.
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
  return {
    detached: !isWin,
    windowsHide: !process.stdout.isTTY,
    windowsVerbatimArguments: isWin,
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
export function resolveSpawnEnv(resolved: ResolvedTarget): NodeJS.ProcessEnv {
  if (resolved.kind === 'command')
    return enhancedEnv({
      ...materializeEnv(resolved.group.env),
      ...materializeEnv(resolved.target.env),
    });
  const groupEnv = resolved.target.inheritGroupEnv
    ? materializeEnv(resolved.group.env)
    : {};
  return enhancedEnv({ ...groupEnv, ...materializeEnv(resolved.target.env) });
}

/**
 * Signal the child's whole tree. Returns the error that made the attempt
 * impossible, or null when the kill was dispatched (which on Windows means
 * "the helpers were launched", not "the tree is gone" — they are
 * asynchronous, and a forced kill's failure is logged from its callback).
 *
 * Windows has no signals: SIGKILL is `taskkill /T /F`; anything else is the
 * graceful attempt — Ctrl+C to the service's console plus a soft
 * `taskkill /T` for windowed processes — that the caller escalates from
 * after its grace period.
 */
export function killGroup(
  child: ChildProcessWithoutNullStreams | null,
  signal: NodeJS.Signals,
): Error | null {
  if (!child?.pid) return null;
  if (isWin) {
    if (signal === 'SIGKILL') return forceKillTree(child.pid);
    // An npm/pnpm `.cmd` service makes cmd.exe ask «Terminate batch job
    // (Y/N)?» on stdin after Ctrl+C: an ended stdin answers it with EOF
    // instead of leaving it waiting for the forced stop.
    child.stdin?.end();
    return softKillTree(child.pid);
  }
  try {
    process.kill(-child.pid, signal);
    return null;
  } catch {
    try {
      child.kill(signal);
      return null;
    } catch (error: unknown) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }
}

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
 * gracefully). Each `taskkill /T /F` runs synchronously while the budget
 * lasts; a tree it leaves no time for only gets its taskkill dispatched,
 * so nothing guarantees every tree stopped before Windows ends DevBar.
 * POSIX SIGKILL is delivered synchronously already.
 */
export function forceKillTrees(
  children: ReadonlyArray<ChildProcessWithoutNullStreams>,
  budgetMs = SESSION_END_BUDGET_MS,
  now: () => number = Date.now,
): void {
  const deadline = now() + budgetMs;
  // Descendants first, while their roots still lead them: one that ignored
  // an earlier Ctrl+C (or a `start /b` child) outlives a root already gone.
  const descendants = isWin
    ? treeSync(children, budgetMs / 2)
    : new Map<number, number>();
  // Trees a stop under way recorded: their roots may be gone already.
  for (const entry of stopping.values())
    for (const [pid, created] of entry.recorded ?? [])
      descendants.set(pid, created);
  for (const child of children) {
    if (!child.pid) continue;
    const left = deadline - now();
    if (!isWin || left <= 0) {
      killGroup(child, 'SIGKILL');
      continue;
    }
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
  if (descendants.size === 0) return;
  const left = deadline - now();
  // A pid freed since the read may already be someone else's: only the ones
  // a fresh read still shows with the same creation time are killed.
  const survivors =
    left > 0 ? stillTheSame(descendants, readTableSync(left)) : [];
  if (survivors.length === 0) return;
  // «Not found» for those the /T above already took: expected, not logged.
  spawnSync(windowsTool('taskkill.exe'), killArgs(survivors), {
    windowsHide: true,
    timeout: Math.max(1, deadline - now()),
  });
}

/** `taskkill /F /PID a /PID b…` */
function killArgs(pids: readonly number[]): string[] {
  return ['/F', ...pids.flatMap((pid) => ['/PID', String(pid)])];
}

/** One synchronous read of Windows' process table; empty when it fails. */
function readTableSync(timeoutMs: number): Map<number, ProcessEntry> {
  try {
    return parseProcessTable(
      execFileSync(windowsTool('powershell.exe'), WINDOWS_PID_TABLE_ARGS, {
        windowsHide: true,
        timeout: Math.max(1, Math.min(1_500, timeoutMs)),
        encoding: 'utf8',
      }),
    );
  } catch (error: unknown) {
    console.warn(
      `process table read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new Map();
  }
}

/** The descendants (roots excluded) of `children`, with creation times. */
function treeSync(
  children: ReadonlyArray<ChildProcessWithoutNullStreams>,
  timeoutMs: number,
): Map<number, number> {
  const table = readTableSync(timeoutMs);
  const tree = new Map<number, number>();
  for (const { pid } of children)
    if (pid !== undefined)
      for (const [child, created] of descendantsSince(pid, table))
        tree.set(child, created);
  return tree;
}

/** The recorded pids `table` still shows with the same creation time. */
function stillTheSame(
  recorded: ReadonlyMap<number, number>,
  table: ReadonlyMap<number, ProcessEntry>,
): number[] {
  return [...recorded]
    .filter(([pid, created]) => table.get(pid)?.created === created)
    .map(([pid]) => pid);
}

/**
 * The Windows stop timeline, from stop():
 *   0 s           a FRESH process-table read starts (the tree, root alive);
 *   ≤1.5 s        SNAPSHOT_WAIT_MS: read or not, the soft stop is SENT —
 *                 Ctrl+C plus a soft taskkill /T; the timers below start;
 *   sent + 5 s    STOP_GRACE_MS: taskkill /T /F of a root still running,
 *                 and the reap's forced kill of descendants that outlived it;
 *   sent + 5.5 s  STOP_GIVE_UP_MS: stop() reports the failure;
 *   + 0.5 s       REAP_KILL_MS: the reap's taskkill, the last thing a stop
 *                 waits for — at most 1.5 + 5.5 + 0.5 = 7.5 s, under the
 *                 shutdown's 8 s `stopAllDeadlineMs`.
 */
const SNAPSHOT_WAIT_MS = 1_500;
export const STOP_GRACE_MS = 5_000;
export const STOP_GIVE_UP_MS = 5_500;
const REAP_KILL_MS = 500;
/** How often a reap checks whether the outlived descendants are gone. */
const REAP_POLL_MS = 500;

/**
 * Each soft-stopped tree: its descendants, read before Ctrl+C (a child that
 * ignores it — `start /b`, a detached node — survives its root's exit, and
 * nothing else would know it belonged to the service), once read, and when
 * the soft stop was sent.
 */
interface StoppingTree {
  tree: Promise<Map<number, number>>;
  recorded: Map<number, number> | null;
  sentAt: number;
}
const stopping = new Map<number, StoppingTree>();

/** The read in flight, which polls share; and one not launched yet. */
let tableRead: Promise<Map<number, ProcessEntry> | null> | null = null;
let queuedRead: Promise<Map<number, ProcessEntry> | null> | null = null;

/** One read of Windows' process table; null (logged) when it fails. */
function launchRead(): Promise<Map<number, ProcessEntry> | null> {
  const read = new Promise<Map<number, ProcessEntry> | null>((resolve) => {
    execFile(
      windowsTool('powershell.exe'),
      WINDOWS_PID_TABLE_ARGS,
      { windowsHide: true, timeout: 5_000 },
      (error, stdout) => {
        if (error) console.warn(`process table read failed: ${error.message}`);
        resolve(error ? null : parseProcessTable(String(stdout)));
      },
    );
  });
  tableRead = read;
  void read.then(() => {
    if (tableRead === read) tableRead = null;
  });
  return read;
}

/**
 * A read started after this call: what a stop records must show its root.
 * Every stop asking in the same tick (a `stopAll`) shares it.
 */
function freshTable(): Promise<Map<number, ProcessEntry> | null> {
  queuedRead ??= Promise.resolve().then(() => {
    queuedRead = null;
    return launchRead();
  });
  return queuedRead;
}

/** Any read under way, or a new one: what a reap's poll needs. */
function readTable(): Promise<Map<number, ProcessEntry> | null> {
  return tableRead ?? queuedRead ?? launchRead();
}

/** `work`'s value, or null once `ms` went by. */
function before<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The graceful stop. Windows first records the tree with a fresh read,
 * waiting `SNAPSHOT_WAIT_MS` at most (once Ctrl+C ends the root, its
 * children hang below nothing in the table); `spawnedAt` stands in for the
 * root's creation time should the read miss it. Resolves when the soft
 * stop was sent — the moment its grace starts — with the error that made
 * it impossible; skipped once `done()`.
 */
export async function softStop(
  child: ChildProcessWithoutNullStreams,
  spawnedAt: number | null,
  done: () => boolean,
): Promise<Error | null> {
  const pid = child.pid;
  if (!isWin || !pid) return killGroup(child, 'SIGTERM');
  const entry: StoppingTree = {
    tree: freshTable().then((table) =>
      descendantsSince(pid, table ?? new Map(), spawnedAt ?? undefined),
    ),
    recorded: null,
    sentAt: Date.now(),
  };
  stopping.set(pid, entry);
  entry.recorded = await before(entry.tree, SNAPSHOT_WAIT_MS);
  void entry.tree.then((tree) => (entry.recorded = tree));
  if (done()) return null;
  entry.sentAt = Date.now();
  return killGroup(child, 'SIGTERM');
}

/** Reaps still under way: a quit waits for them (`reapsSettled`). */
const reaps = new Set<Promise<void>>();

/**
 * The stop of the tree rooted at `root` settled (its root exited, or the
 * stop gave up). Descendants recorded when it began get the rest of the
 * grace to finish what they write; those still running then are forced
 * down — they would keep the service's port. Windows only. Resolves once
 * they are gone or killed, `REAP_KILL_MS` after the grace at most.
 */
export function reapTree(root: number): Promise<void> {
  const run = reap(root);
  reaps.add(run);
  void run.finally(() => reaps.delete(run));
  return run;
}

/** Every reap under way finished, or `ms` went by. */
export async function reapsSettled(ms: number): Promise<void> {
  await before(Promise.all(reaps), ms);
}

async function reap(root: number): Promise<void> {
  const entry = stopping.get(root);
  stopping.delete(root);
  if (!entry) return;
  const graceEnd = entry.sentAt + STOP_GRACE_MS;
  const recorded = await before(entry.tree, graceEnd - Date.now());
  if (!recorded || recorded.size === 0) return;
  // Each read drops the gone ones, and pids reused since by another
  // process; past the grace no new read starts: the last one decides.
  let survivors = [...recorded.keys()];
  while (Date.now() < graceEnd) {
    const table = await before(readTable(), graceEnd - Date.now());
    if (table) survivors = stillTheSame(recorded, table);
    if (survivors.length === 0) return;
    await sleep(Math.min(REAP_POLL_MS, graceEnd - Date.now()));
  }
  await new Promise<void>((resolve) => {
    execFile(
      windowsTool('taskkill.exe'),
      killArgs(survivors),
      { windowsHide: true, timeout: REAP_KILL_MS },
      (error) => {
        if (error)
          console.error(
            `taskkill of ${String(root)}'s survivors failed: ${error.message}`,
          );
        resolve();
      },
    );
  });
}

/** No process groups on Windows: taskkill /T walks the whole tree. */
function forceKillTree(pid: number): Error | null {
  try {
    // Log the async failure: a swallowed taskkill error is the only way
    // stop() can reach its 6.5 s give-up, and without this line the give-up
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
 * what it is writing. Both steps are best effort and their refusals expected
 * (a console process "can only be terminated forcefully" by taskkill): the
 * forced kill after the grace period is what guarantees the stop.
 */
function softKillTree(pid: number): Error | null {
  // Ctrl+C only for a service with a console of its own (a GUI-launched
  // DevBar hides each one's): one started from a terminal shares DevBar's,
  // where the event would also hit DevBar and the terminal itself.
  if (serviceSpawnOptions().windowsHide) sendCtrlC(pid);
  try {
    execFile(
      windowsTool('taskkill.exe'),
      ['/pid', String(pid), '/T'],
      { windowsHide: true },
      () => undefined,
    );
    return null;
  } catch {
    return forceKillTree(pid);
  }
}

/** Launch the Ctrl+C helper; one that cannot even start is logged. */
function sendCtrlC(pid: number): void {
  const launchFailed = (error: Error): void =>
    console.warn(`Ctrl+C helper for ${String(pid)} failed: ${error.message}`);
  try {
    const helper = execFile(
      windowsTool('powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', ctrlCScript(pid)],
      // Under the 5 s grace: never alive past the forced kill.
      { windowsHide: true, timeout: CTRL_C_HELPER_TIMEOUT_MS },
      (error) => {
        softKillHelpers.delete(pid);
        // A string code (ENOENT…) is a launch failure; an exit code is the
        // helper's own answer, refused when the console is already gone.
        if (typeof (error as NodeJS.ErrnoException | null)?.code === 'string')
          launchFailed(error as Error);
      },
    );
    softKillHelpers.set(pid, helper);
  } catch (error: unknown) {
    launchFailed(error instanceof Error ? error : new Error(String(error)));
  }
}

/** How long the Ctrl+C helper may run: less than stop()'s 5 s grace. */
const CTRL_C_HELPER_TIMEOUT_MS = 4_000;

/** The Ctrl+C helper of each service being stopped, by service pid. */
const softKillHelpers = new Map<number, { kill: () => boolean }>();

/**
 * The stop of `pid` settled: a Ctrl+C helper still running (PowerShell is
 * slow to start) has nothing left to do, and must not outlive it; nor must
 * a descendant that outlived the root (see `reapTree`). Resolves once the
 * reap finished: `REAP_KILL_MS` after the grace at most.
 */
export function releaseSoftKill(pid: number | undefined): Promise<void> {
  if (pid === undefined) return Promise.resolve();
  softKillHelpers.get(pid)?.kill();
  softKillHelpers.delete(pid);
  // Descendants that ignored the Ctrl+C would keep the service's port.
  return reapTree(pid);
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
    '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);',
    '[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);',
    "';",
    '[DevBar.Console]::FreeConsole() | Out-Null;',
    `if (-not [DevBar.Console]::AttachConsole(${String(pid)})) { exit 1 };`,
    '[DevBar.Console]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $true) | Out-Null;',
    'if (-not [DevBar.Console]::GenerateConsoleCtrlEvent(0, 0)) { exit 1 };',
    'exit 0',
  ].join('\n');
}
