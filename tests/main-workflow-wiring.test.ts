import { USER_ORIGIN } from '../src/run-origin.js';
import { describe, expect, it, vi } from 'vitest';
import {
  nodeConfirmations,
  workflowFeedback,
} from '../src/main/workflow-wiring.js';
import { normalizeGroup } from '../src/groups-model.js';
import type { Workflow } from '../src/domain-types.js';
import { graph } from './helpers/pipeline.js';

/**
 * `src/main/workflow-wiring.ts` — what the user hears about a workflow run:
 * the error toast, the completion notification and the manual confirmation,
 * each naming the workflow.
 */

const workflow = (kind: 'startup' | 'manual'): Workflow => ({
  id: 'w1',
  name: 'Backup',
  enabled: true,
  hidden: false,
  trigger:
    kind === 'startup'
      ? { kind: 'startup' }
      : {
          kind: 'manual',
          confirm: true,
        },
  graph: graph(['A', 'B'], ['trigger>A', 'A>B']),
});

function harness(bootReportsIt = false) {
  const toast = vi.fn();
  const notify = vi.fn();
  const confirm = vi.fn(() => Promise.resolve(true));
  const feedback = workflowFeedback({
    toast,
    notify,
    confirm,
    bootReportsStartupFailure: () => bootReportsIt,
    totalScripts: () => 8,
  });
  return { feedback, toast, notify, confirm };
}

describe('src/main/workflow-wiring.ts', () => {
  it('names the workflow and the failed scripts in the error toast', () => {
    const h = harness();
    h.feedback.onError(workflow('manual'), 'scripts_failed:2', {
      failedScripts: 2,
    });
    expect(h.toast).toHaveBeenCalledWith(
      'error',
      'Workflow «Backup»: Fallaron 2 scripts de 8',
    );
  });

  it('leaves the startup failure to the boot report when there is one', () => {
    const h = harness(true);
    h.feedback.onError(workflow('startup'), 'scripts_failed:1', {
      failedScripts: 1,
    });
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('says when a run completed, and when it did with warnings', () => {
    const h = harness();
    h.feedback.onSuccess(workflow('manual'), {
      runId: 1,
      scriptCount: 2,
      warned: false,
    });
    h.feedback.onSuccess(workflow('manual'), {
      runId: 2,
      scriptCount: 2,
      warned: true,
    });
    expect(h.notify.mock.calls).toEqual([
      ['DevBar — workflows', '«Backup» completado (2 scripts)'],
      ['DevBar — workflows', '«Backup» completado con avisos (2 scripts)'],
    ]);
  });

  it('asks with the workflow name and its script count, with no countdown', async () => {
    const h = harness();
    await h.feedback.confirmWorkflow(workflow('manual'), { via: 'user' });
    expect(h.confirm).toHaveBeenCalledWith(
      {
        name: 'Backup',
        command: 'Workflow · 2 scripts',
        args: [],
        confirmSecs: null,
        confirmOnTimeout: 'cancel',
      },
      { via: 'user' },
      undefined,
    );
  });

  it('counts steps, not scripts, for a workflow that runs more than scripts', async () => {
    const h = harness();
    const mixed: Workflow = {
      ...workflow('manual'),
      graph: {
        blocks: [
          {
            id: 'A',
            scripts: [
              { groupId: 'g', scriptId: 's' },
              { kind: 'action', groupId: 'g', actionId: 'a' },
            ],
            x: 0,
            y: 0,
            requireAll: true,
          },
        ],
        edges: [{ from: 'trigger', to: 'A' }],
      },
    };
    h.feedback.onError(mixed, 'scripts_failed:1', { failedScripts: 1 });
    h.feedback.onSuccess(mixed, { runId: 1, scriptCount: 2, warned: false });
    await h.feedback.confirmWorkflow(mixed, { via: 'user' });
    expect(h.toast).toHaveBeenCalledWith(
      'error',
      'Workflow «Backup»: Falló 1 paso de 8',
    );
    expect(h.notify).toHaveBeenCalledWith(
      'DevBar — workflows',
      '«Backup» completado (2 pasos)',
    );
    expect(h.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'Workflow · 2 pasos' }),
      { via: 'user' },
      undefined,
    );
  });

  it('asks a workflow node its confirmation in the workflow queue, which a cancel clears', async () => {
    const confirmScript = vi.fn(() => Promise.resolve(true));
    const confirmNode = vi.fn(() => Promise.resolve(false));
    const cancelConfirm = vi.fn();
    const wiring = nodeConfirmations(() => ({
      confirmScript,
      confirmNode,
      cancelConfirm,
    }));
    const group = normalizeGroup({
      id: 'g',
      name: 'G',
      actions: [{ id: 'a', name: 'Desplegar', command: 'deploy' }],
    });
    const [action] = group.actions;
    if (!action) throw new Error('fixture');
    expect(await wiring.confirmTarget(action, group, USER_ORIGIN)).toBe(false);
    wiring.cancelConfirm();
    expect(confirmNode).toHaveBeenCalledWith(action, group, USER_ORIGIN);
    expect(confirmScript).not.toHaveBeenCalled();
    expect(cancelConfirm).toHaveBeenCalledTimes(1);
  });
});
