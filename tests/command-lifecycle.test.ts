import { describe, expect, it } from 'vitest';
import {
  isLauncher,
  lifecycleField,
  lifecycleSummary,
  normalizeLifecycle,
  PERSISTENT_LIFECYCLE,
} from '../src/command-lifecycle.js';
import { normalizeCommand } from '../src/groups/normalize.js';

describe('src/command-lifecycle.ts', () => {
  it('reads anything that is not an object as a persistent command', () => {
    expect(normalizeLifecycle(undefined)).toEqual(PERSISTENT_LIFECYCLE);
    expect(normalizeLifecycle('x')).toEqual(PERSISTENT_LIFECYCLE);
  });

  it('keeps a launcher with its trimmed check and stop commands', () => {
    expect(
      normalizeLifecycle({
        persistent: false,
        check: '  docker compose ps -q  ',
        checkNeedsOutput: true,
        stop: ' docker compose down ',
      }),
    ).toEqual({
      persistent: false,
      check: 'docker compose ps -q',
      checkNeedsOutput: true,
      stop: 'docker compose down',
    });
  });

  it('keeps the stop command of a persistent command, as for a foreground docker compose up', () => {
    expect(
      normalizeLifecycle({
        persistent: true,
        checkNeedsOutput: true,
        stop: 'docker compose down',
      }),
    ).toEqual({ ...PERSISTENT_LIFECYCLE, stop: 'docker compose down' });
  });

  it('drops the output rule without a check', () => {
    expect(
      normalizeLifecycle({ persistent: true, checkNeedsOutput: true }),
    ).toEqual(PERSISTENT_LIFECYCLE);
  });

  it('drops blank and oversized command lines', () => {
    expect(
      normalizeLifecycle({
        persistent: false,
        check: '   ',
        stop: 'x'.repeat(4001),
      }),
    ).toEqual({
      persistent: false,
      check: null,
      checkNeedsOutput: false,
      stop: null,
    });
  });

  it('leaves the default out of a stored command', () => {
    expect(lifecycleField({ persistent: true })).toEqual({});
    expect(normalizeCommand({ name: 'a', command: 'b' })).not.toHaveProperty(
      'lifecycle',
    );
  });

  it('stores a non-default lifecycle on the command', () => {
    const command = normalizeCommand({
      name: 'db',
      command: 'docker compose up -d',
      lifecycle: { persistent: false, stop: 'docker compose down' },
    });
    expect(isLauncher(command)).toBe(true);
    expect(command.lifecycle?.stop).toBe('docker compose down');
  });

  it('keeps a persistent command that only has a check', () => {
    const command = normalizeCommand({
      name: 'web',
      command: 'docker compose up',
      lifecycle: { persistent: true, check: 'curl -f localhost' },
    });
    expect(isLauncher(command)).toBe(false);
    expect(command.lifecycle?.check).toBe('curl -f localhost');
  });

  it('summarises what the lifecycle holds', () => {
    expect(lifecycleSummary(PERSISTENT_LIFECYCLE)).toBe('persistente');
    expect(
      lifecycleSummary({
        persistent: false,
        check: 'a',
        checkNeedsOutput: false,
        stop: 'b',
      }),
    ).toBe('termina y sigue fuera · comprobación · parada');
  });
});
