import { describe, expect, it } from 'vitest';
import {
  MAX_WORKFLOW_DEPTH,
  workflowCallRefusal,
} from '../src/pipeline-graph/workflow-calls.js';

const NAMES = [
  { id: 'a', name: 'Entorno local' },
  { id: 'b', name: 'Tests e2e' },
];

describe('src/pipeline-graph/workflow-calls.ts', () => {
  it('allows a call to a workflow outside the chain', () => {
    expect(workflowCallRefusal(['a'], 'b', NAMES)).toBeNull();
  });

  it('names the loop a call back into the chain would close', () => {
    expect(workflowCallRefusal(['a', 'b'], 'a', NAMES)).toBe(
      'Bucle de workflows: Entorno local → Tests e2e → Entorno local',
    );
  });

  it('refuses a workflow calling itself', () => {
    expect(workflowCallRefusal(['a'], 'a', NAMES)).toBe(
      'Bucle de workflows: Entorno local → Entorno local',
    );
  });

  it('refuses one level beyond the maximum depth', () => {
    const full = Array.from({ length: MAX_WORKFLOW_DEPTH }, (_, i) => `w${i}`);
    expect(workflowCallRefusal(full.slice(1), 'x', NAMES)).toBeNull();
    expect(workflowCallRefusal(full, 'x', NAMES)).toBe(
      'Demasiados workflows anidados',
    );
  });
});
