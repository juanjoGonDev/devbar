import { describe, expect, it } from 'vitest';
import { ServiceJobs } from '../src/process/service-jobs.js';
import { spawnPty } from '../src/process/pty-child.js';
import type { WindowsJob } from '../src/process/windows-job.js';
import { fakePtyModule } from './helpers/fake-pty.js';

const job = (): WindowsJob => ({
  empty: () => null,
  terminate: () => undefined,
  close: () => undefined,
});

describe('src/process/service-jobs.ts', () => {
  it('puts a terminal run in its job once its pid is known', () => {
    const module = fakePtyModule();
    const child = spawnPty(
      module,
      { file: 'cmd.exe', args: ['/c', 'dev'] },
      { cwd: 'C:\\', env: {}, windows: true },
    );
    const pty = module.spawned[0];
    const late = pty as unknown as { pid: number };
    late.pid = 0;
    const made: number[] = [];
    const jobs = new ServiceJobs();
    jobs.attachWhenKnown(child, (pid) => (made.push(pid), job()));
    expect(jobs.get(child)).toBeNull();
    late.pid = 77;
    pty?.emit('hello');
    expect(made).toEqual([77]);
    expect(jobs.get(child)).not.toBeNull();
  });

  it('puts a run with a pid in its job at once', () => {
    const jobs = new ServiceJobs();
    const child = { pid: 12 };
    const made: number[] = [];
    jobs.attachWhenKnown(child, (pid) => (made.push(pid), job()));
    expect(made).toEqual([12]);
    expect(jobs.get(child)).not.toBeNull();
  });
});
