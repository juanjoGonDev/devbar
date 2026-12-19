import type {
  PtyModule,
  PtyProcess,
  PtySpawnOptions,
} from '../../src/process/pty-child.js';

export interface FakePty extends PtyProcess {
  file: string;
  args: string[] | string;
  options: PtySpawnOptions;
  written: string[];
  killed: (string | undefined)[];
  sizes: [number, number][];
  emit(data: string): void;
  exit(exitCode: number, signal?: number): void;
}

export function fakePtyModule(): PtyModule & { spawned: FakePty[] } {
  const spawned: FakePty[] = [];
  return {
    spawned,
    spawn(file, args, options) {
      const data = new Set<(d: string) => void>();
      const exits = new Set<
        (e: { exitCode: number; signal?: number }) => void
      >();
      const pty: FakePty = {
        pid: 5000 + spawned.length,
        file,
        args,
        options,
        written: [],
        killed: [],
        sizes: [],
        onData: (listener) => {
          data.add(listener);
          return { dispose: () => data.delete(listener) };
        },
        onExit: (listener) => {
          exits.add(listener);
          return { dispose: () => exits.delete(listener) };
        },
        write: (chunk) => pty.written.push(chunk),
        resize: (cols, rows) => pty.sizes.push([cols, rows]),
        kill: (signal) => pty.killed.push(signal),
        emit: (chunk) => {
          for (const listener of data) listener(chunk);
        },
        exit: (exitCode, signal) => {
          for (const listener of exits)
            listener(
              signal === undefined ? { exitCode } : { exitCode, signal },
            );
        },
      };
      spawned.push(pty);
      return pty;
    },
  };
}
