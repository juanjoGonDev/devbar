import { describe, expect, it } from 'vitest';
import { scriptContext } from '../src/main/prompt-context.js';
import { elementScript } from '../src/main/prompt-model.js';
import { makeCommand } from './helpers/main-fakes.js';

describe('src/main/prompt-context.ts', () => {
  it('asks to stop with the stop command when one is given', () => {
    const command = makeCommand({ name: 'Docker', confirm: true });

    const context = scriptContext(
      elementScript(command, 'docker compose down'),
      'Back',
      '',
    );

    expect(context).toMatchObject({
      title: '¿Detener «Docker» con su comando de parada?',
      command: 'docker compose down',
      confirmLabel: 'Detener',
    });
  });

  it('never runs a stop command because nobody answered', () => {
    const command = makeCommand({ confirm: true, confirmOnTimeout: 'confirm' });

    const context = scriptContext(
      elementScript(command, 'rm -rf data'),
      null,
      '',
    );

    expect(context.onTimeout).toBe('cancel');
  });

  it('keeps the default question to run an element', () => {
    const context = scriptContext(elementScript(makeCommand()), 'Back', '');

    expect(context.title).toBeUndefined();
    expect(context.confirmLabel).toBeUndefined();
  });
});
