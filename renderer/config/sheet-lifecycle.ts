import type { CommandLifecycle } from '../../src/domain-types.js';
import {
  MAX_LIFECYCLE_COMMAND_LENGTH,
  normalizeLifecycle,
  PERSISTENT_LIFECYCLE,
} from '../../src/command-lifecycle.js';

export interface SheetLifecycleElements {
  modes: HTMLInputElement[];
  launcherHint: HTMLElement;
  check: HTMLInputElement;
  checkNeedsOutput: HTMLInputElement;
  stopField: HTMLElement;
  stop: HTMLInputElement;
}

export interface SheetLifecycle {
  fill(lifecycle: CommandLifecycle | undefined): void;
  read(): CommandLifecycle;
}

export function createSheetLifecycle(
  els: SheetLifecycleElements,
): SheetLifecycle {
  els.check.maxLength = MAX_LIFECYCLE_COMMAND_LENGTH;
  els.stop.maxLength = MAX_LIFECYCLE_COMMAND_LENGTH;

  const persistent = (): boolean =>
    els.modes.find((radio) => radio.checked)?.value !== 'launcher';

  function paint(): void {
    const launcher = !persistent();
    els.launcherHint.hidden = !launcher;
    els.stopField.hidden = !launcher;
    els.checkNeedsOutput.disabled = els.check.value.trim() === '';
  }

  for (const radio of els.modes) radio.addEventListener('change', paint);
  els.check.addEventListener('input', paint);

  return {
    fill(lifecycle) {
      const stored = lifecycle ?? PERSISTENT_LIFECYCLE;
      for (const radio of els.modes)
        radio.checked =
          radio.value === (stored.persistent ? 'persistent' : 'launcher');
      els.check.value = stored.check ?? '';
      els.checkNeedsOutput.checked = stored.checkNeedsOutput;
      els.stop.value = stored.stop ?? '';
      paint();
    },
    read: () =>
      normalizeLifecycle({
        persistent: persistent(),
        check: els.check.value,
        checkNeedsOutput: els.checkNeedsOutput.checked,
        stop: els.stop.value,
      }),
  };
}
