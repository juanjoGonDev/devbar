import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Koffi } from '../src/process/windows-job.js';

/**
 * Job objects come from koffi, loaded only on Windows and only once: a
 * failure is said once, and the services stop by their root as before.
 * (The kernel32 calls themselves only run on Windows CI.)
 */
async function load(platform: NodeJS.Platform) {
  vi.resetModules();
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  return import('../src/process/windows-job.js');
}

/** What the fake kernel32 answers, and what it was asked. */
interface Kernel32 {
  job: object | null;
  process: object | null;
  assigned: number;
  /** Active processes the query reports; null makes the query fail. */
  active: number | null;
  calls: string[];
}

/** A koffi whose kernel32 is `k`: the binding runs, on every OS. */
function fakeKoffi(k: Kernel32): Koffi {
  const name = (handle: unknown): string =>
    handle === k.process ? 'process' : 'job';
  const fns: Record<string, (...args: never[]) => unknown> = {
    CreateJobObjectW: () => k.job,
    OpenProcess: (access: number, inherit: number, pid: number) => {
      k.calls.push(`open:${String(access)}:${String(inherit)}:${String(pid)}`);
      return k.process;
    },
    AssignProcessToJobObject: () => k.assigned,
    QueryInformationJobObject: (
      _job: unknown,
      infoClass: number,
      info: { ActiveProcesses?: number },
      size: number,
    ) => {
      k.calls.push(`query:${String(infoClass)}:${String(size)}`);
      if (k.active === null) return 0;
      info.ActiveProcesses = k.active;
      return 1;
    },
    TerminateJobObject: (_job: unknown, code: number) => {
      k.calls.push(`terminate:${String(code)}`);
      return 1;
    },
    CloseHandle: (handle: unknown) => {
      k.calls.push(`close:${name(handle)}`);
      return 1;
    },
  };
  return {
    load: (library: string) => {
      k.calls.push(`load:${library}`);
      return {
        func: (definition: string) => {
          const fn = fns[/(\w+)\(/.exec(definition)?.[1] ?? ''];
          if (!fn) throw new Error(`unexpected ${definition}`);
          return fn;
        },
      };
    },
    struct: (structName: string, fields: Record<string, string>) => {
      k.calls.push(`struct:${structName}:${Object.keys(fields).join(',')}`);
      return {};
    },
    sizeof: () => 48,
  } as unknown as Koffi;
}

function kernel32(overrides: Partial<Kernel32> = {}): Kernel32 {
  return {
    job: { handle: 'job' },
    process: { handle: 'process' },
    assigned: 1,
    active: 2,
    calls: [],
    ...overrides,
  };
}

/** A koffi whose kernel32 only frees and attaches consoles. */
function consoleKoffi(freed: number, calls: string[]): () => Koffi {
  const fns: Record<string, (...args: never[]) => number> = {
    FreeConsole: () => {
      calls.push('free');
      return freed;
    },
    AttachConsole: (pid: number) => {
      calls.push(`attach:${String(pid)}`);
      return 1;
    },
  };
  return () =>
    ({
      load: () => ({
        func: (definition: string) =>
          fns[/(\w+)\(/.exec(definition)?.[1] ?? ''],
      }),
    }) as unknown as Koffi;
}

describe('src/process/windows-job.ts', () => {
  describe('isolatePackagedServiceConsole', () => {
    const FLAG = 'DEVBAR_INTERNAL_ISOLATED_SERVICE_CONSOLE';
    afterEach(() => {
      delete process.env[FLAG];
    });

    it('leaves the console alone off Windows', async () => {
      const { detachCurrentConsole } = await load('darwin');
      const calls: string[] = [];

      detachCurrentConsole(consoleKoffi(1, calls))?.();

      expect(calls).toEqual([]);
    });

    it('frees the launcher console, flags isolated services and can reattach once', async () => {
      const { isolatePackagedServiceConsole } = await load('win32');
      const calls: string[] = [];

      const restore = isolatePackagedServiceConsole(consoleKoffi(1, calls));
      restore?.();
      restore?.();

      expect(process.env[FLAG]).toBe('1');
      expect(calls).toEqual(['free', `attach:${String(process.ppid)}`]);
    });

    it('keeps a write to the freed console from crashing DevBar', async () => {
      const { isolatePackagedServiceConsole } = await load('win32');
      const before = [process.stdout, process.stderr].map((stream) =>
        stream.listeners('error'),
      );

      isolatePackagedServiceConsole(consoleKoffi(1, []));

      const added = [process.stdout, process.stderr].map((stream, i) =>
        stream.listeners('error').filter((l) => !before[i]?.includes(l)),
      );
      try {
        for (const [i, stream] of [process.stdout, process.stderr].entries()) {
          expect(added[i]).toHaveLength(1);
          expect(() =>
            added[i]?.[0]?.call(stream, new Error('write EBADF')),
          ).not.toThrow();
        }
      } finally {
        for (const [i, stream] of [process.stdout, process.stderr].entries())
          for (const listener of added[i] ?? [])
            stream.off('error', listener as () => void);
      }
    });

    it('keeps the shared console when it cannot be freed', async () => {
      const { isolatePackagedServiceConsole } = await load('win32');

      expect(isolatePackagedServiceConsole(consoleKoffi(0, []))).toBeNull();
      expect(process.env[FLAG]).toBeUndefined();
    });

    it('says why when koffi cannot load, and keeps the shared console', async () => {
      const { isolatePackagedServiceConsole } = await load('win32');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const restore = isolatePackagedServiceConsole(() => {
        throw new Error('no koffi');
      });

      expect(restore).toBeNull();
      expect(process.env[FLAG]).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        'Could not isolate DevBar from its launcher console: no koffi',
      );
    });
  });

  describe('kernel32Jobs', () => {
    async function jobsFor(k: Kernel32) {
      const { kernel32Jobs } = await load('win32');
      return kernel32Jobs(fakeKoffi(k));
    }

    it('puts the root in a new job, with only the rights the job needs', async () => {
      const k = kernel32();
      const job = (await jobsFor(k))(4242);
      expect(job).not.toBeNull();
      expect(k.calls).toEqual([
        'load:kernel32.dll',
        expect.stringContaining('ActiveProcesses'),
        // PROCESS_TERMINATE | PROCESS_SET_QUOTA, not inherited.
        'open:257:0:4242',
        'close:process',
      ]);
    });

    it('reads how many processes the job still holds', async () => {
      const k = kernel32();
      const job = (await jobsFor(k))(4242);
      k.calls.length = 0;
      expect(job?.empty()).toBe(false);
      k.active = 0;
      expect(job?.empty()).toBe(true);
      // JobObjectBasicAccountingInformation, into a struct of its size.
      expect(k.calls).toEqual(['query:1:48', 'query:1:48']);
      k.active = null;
      expect(job?.empty()).toBeNull(); // unreadable: unknown, not empty
    });

    it('terminates the job, and lets go of it once', async () => {
      const k = kernel32();
      const job = (await jobsFor(k))(4242);
      k.calls.length = 0;
      job?.terminate();
      job?.close();
      job?.close();
      expect(k.calls).toEqual(['terminate:1', 'close:job']);
      // A job let go of says nothing and ends nothing.
      expect(job?.empty()).toBeNull();
      job?.terminate();
      expect(k.calls).toEqual(['terminate:1', 'close:job']);
    });

    it('loads kernel32 to hold a pid, even before any service started, and lets it go', async () => {
      const { holdProcess, kernel32Jobs } = await load('win32');
      const k = kernel32();
      const release = holdProcess(4242, () => kernel32Jobs(fakeKoffi(k)));
      expect(k.calls[0]).toBe('load:kernel32.dll');
      k.calls = k.calls.filter((c) => !/^(load|struct):/.test(c));
      // SYNCHRONIZE only: enough to keep the pid from being reused.
      expect(k.calls).toEqual(['open:1048576:0:4242']);
      release?.();
      expect(k.calls).toEqual(['open:1048576:0:4242', 'close:process']);
      k.process = null; // already gone: nothing to hold
      expect(holdProcess(4242)).toBeNull();
    });

    it('gives no job when one cannot be created', async () => {
      const k = kernel32({ job: null });
      expect((await jobsFor(k))(4242)).toBeNull();
      expect(k.calls.filter((c) => c.startsWith('open'))).toEqual([]);
    });

    it('lets go of the job when the root cannot be opened', async () => {
      const k = kernel32({ process: null });
      expect((await jobsFor(k))(4242)).toBeNull();
      expect(k.calls.at(-1)).toBe('close:job');
    });

    it('lets go of both handles when the root cannot join the job', async () => {
      const k = kernel32({ assigned: 0 });
      expect((await jobsFor(k))(4242)).toBeNull();
      expect(k.calls.slice(-2)).toEqual(['close:process', 'close:job']);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers no jobs off Windows, loading nothing', async () => {
    const { holdProcess, windowsJobs } = await load('darwin');
    const loader = vi.fn(() => () => null);
    expect(windowsJobs(loader)).toBeNull();
    expect(holdProcess(4242, loader)).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });

  it('loads the job API once on Windows', async () => {
    const { windowsJobs } = await load('win32');
    const factory = () => null;
    const loader = vi.fn(() => factory);
    expect(windowsJobs(loader)).toBe(factory);
    expect(windowsJobs(loader)).toBe(factory);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('says once that koffi did not load, then stops by the root', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { windowsJobs } = await load('win32');
    const loader = vi.fn((): never => {
      throw new Error('Cannot find the native Koffi module');
    });
    expect(windowsJobs(loader)).toBeNull();
    expect(windowsJobs(loader)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Cannot find the native Koffi module'),
    );
  });
});
