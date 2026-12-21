import { stepCountText } from './node-catalog.js';
import { isScriptRef } from '../../src/pipeline-graph.js';
import { formatScriptCount } from '../../src/pipeline-labels.js';
import type { Pipeline } from '../../src/domain-types.js';

/** `3 scripts`: how many pre-scripts the canvas holds, for its status pill. */
export function pipelineSummaryText(pipeline: Pipeline): string {
  const refs = pipeline.blocks.flatMap((block) => block.scripts);
  return refs.every(isScriptRef)
    ? formatScriptCount(refs.length)
    : stepCountText(refs.length);
}
