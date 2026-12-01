/**
 * Windows job objects, for services only: every process a service starts —
 * children, `start /b` detached ones, grandchildren that ignore Ctrl+C —
 * stays in the job its root was put in, even once that root has exited. So
 * the stop can wait until the job is EMPTY, and the forced stop ends all of
 * it at once. Actions and pre-scripts get none: what they launch (`code .`,
 * `start <app>`) is meant to outlive them.
 *
 * Reached through koffi (an FFI to kernel32), loaded lazily and only on
 * Windows. When it cannot load, services are stopped by their root process
 * as before (a `taskkill /T` that cannot walk a root already gone).
 *
 * This job does not kill its processes when its last handle closes (no
 * JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE), but libuv already puts every child
 * it spawns in a kill-on-close job of its own. That one lets their own
 * children break away silently — which is how an action's `start <app>`
 * outlives DevBar — but a service's job nests inside it with no breakaway
 * allowed. So every process of a service ends when DevBar does: a crash,
 * Task Manager, a session end.
 */
import { createRequire } from 'node:module';
import { isWin } from '../platform.js';

export interface WindowsJob {
  /** Whether no process of the service runs any more; null when unknown. */
  empty(): boolean | null;
  /** Ends every process in the job at once. */
  terminate(): void;
  /** Lets go of the job; its processes, if any, keep running. */
  close(): void;
}

/** Puts `pid` (and everything it starts from then on) in a new job. */
export type JobFactory = (pid: number) => WindowsJob | null;

const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;
const SYNCHRONIZE = 0x0010_0000;
/** JOBOBJECTINFOCLASS JobObjectBasicAccountingInformation. */
const BASIC_ACCOUNTING = 1;

/** The part of koffi this module uses (a fake in tests). */
export type Koffi = Pick<typeof import('koffi'), 'load' | 'struct' | 'sizeof'>;

const requireKoffi = (): Koffi =>
  createRequire(import.meta.url)('koffi') as Koffi;

const ignoreStreamError = (): void => undefined;

/** Detach a packaged GUI from any console inherited from its launcher. */
export function detachCurrentConsole(
  koffi: () => Koffi = requireKoffi,
): (() => void) | null {
  if (!isWin) return () => undefined;
  try {
    const kernel32 = koffi().load('kernel32.dll');
    const freeConsole = kernel32.func(
      'int FreeConsole()',
    ) as unknown as () => number;
    const attachConsole = kernel32.func(
      'int AttachConsole(uint32_t processId)',
    ) as unknown as (processId: number) => number;
    // FreeConsole succeeds even when already detached. GetConsoleWindow is
    // not a reliable attachment check in terminal/pseudoconsole hosts.
    if (freeConsole() === 0) return null;
    // Stdout and stderr still hold the freed console's handles: the next
    // console.log would fail with EBADF and, unhandled, crash DevBar. The
    // log file keeps every line; only the console copy is dropped.
    for (const stream of [process.stdout, process.stderr])
      stream.on('error', ignoreStreamError);

    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      if (process.ppid > 0) attachConsole(process.ppid);
    };
  } catch (error: unknown) {
    console.warn(
      `Could not isolate DevBar from its launcher console: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/** Prepare packaged Windows services to inherit their own hidden console. */
export function isolatePackagedServiceConsole(
  koffi?: () => Koffi,
): (() => void) | null {
  const restore = detachCurrentConsole(koffi);
  if (restore === null) return null;
  process.env.DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE = '1';
  return restore;
}

/** kernel32's job API through koffi. Throws when koffi cannot load. */
export function kernel32Jobs(koffi: Koffi = requireKoffi()): JobFactory {
  const kernel32 = koffi.load('kernel32.dll');
  const accounting = koffi.struct('JOBOBJECT_BASIC_ACCOUNTING_INFORMATION', {
    TotalUserTime: 'int64',
    TotalKernelTime: 'int64',
    ThisPeriodTotalUserTime: 'int64',
    ThisPeriodTotalKernelTime: 'int64',
    TotalPageFaultCount: 'uint32',
    TotalProcesses: 'uint32',
    ActiveProcesses: 'uint32',
    TotalTerminatedProcesses: 'uint32',
  });
  const createJob = kernel32.func(
    'void *CreateJobObjectW(void *attributes, const char16_t *name)',
  );
  const openProcess = kernel32.func(
    'void *OpenProcess(uint32_t access, int inherit, uint32_t pid)',
  );
  const assign = kernel32.func(
    'int AssignProcessToJobObject(void *job, void *process)',
  );
  const query = kernel32.func(
    'int QueryInformationJobObject(void *job, int infoClass, _Out_ JOBOBJECT_BASIC_ACCOUNTING_INFORMATION *info, uint32_t length, void *returned)',
  );
  const terminate = kernel32.func(
    'int TerminateJobObject(void *job, uint32_t exitCode)',
  );
  const closeHandle = kernel32.func('int CloseHandle(void *handle)');
  const size = koffi.sizeof(accounting);
  holder = (pid) => {
    const handle: unknown = openProcess(SYNCHRONIZE, 0, pid);
    return handle ? () => void closeHandle(handle) : null;
  };

  return (pid) => {
    const job: unknown = createJob(null, null);
    if (!job) return null;
    const process: unknown = openProcess(
      PROCESS_TERMINATE | PROCESS_SET_QUOTA,
      0,
      pid,
    );
    const assigned = process ? assign(job, process) !== 0 : false;
    if (process) closeHandle(process);
    if (!assigned) {
      closeHandle(job);
      return null;
    }
    let open = true;
    return {
      empty: () => {
        if (!open) return null;
        const info: { ActiveProcesses?: number } = {};
        return query(job, BASIC_ACCOUNTING, info, size, null) !== 0
          ? info.ActiveProcesses === 0
          : null;
      },
      terminate: () => {
        if (open) terminate(job, 1);
      },
      close: () => {
        if (!open) return;
        open = false;
        closeHandle(job);
      },
    };
  };
}

/** Opens a handle to `pid`, once kernel32 is loaded; see `holdProcess`. */
let holder: ((pid: number) => (() => void) | null) | null = null;

/**
 * Keeps `pid` from being handed to another process until the returned
 * release runs: Windows does not reuse the pid of a process someone still
 * holds a handle to. Null when job objects are unavailable (or `pid` is
 * already gone). Loads kernel32 itself: an action stopped before any
 * service started still gets its pid held. `load` as in `windowsJobs`.
 */
export function holdProcess(
  pid: number,
  load?: () => JobFactory,
): (() => void) | null {
  windowsJobs(load);
  return holder?.(pid) ?? null;
}

/** The factory once loaded: null off Windows, or when koffi failed (said once). */
let jobs: JobFactory | null | undefined;

/**
 * The job factory, loaded on first use. `load` is the loader, swappable in
 * tests; a failure is logged once and the services fall back to the
 * root-process stop.
 */
export function windowsJobs(
  load: () => JobFactory = kernel32Jobs,
): JobFactory | null {
  if (jobs !== undefined) return jobs;
  if (!isWin) return (jobs = null);
  try {
    jobs = load();
  } catch (error: unknown) {
    console.warn(
      `Windows job objects unavailable, services stop by their root process: ${error instanceof Error ? error.message : String(error)}`,
    );
    jobs = null;
  }
  return jobs;
}
