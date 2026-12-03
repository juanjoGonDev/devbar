import { afterEach, describe, expect, it } from 'vitest';
import { REPORT_TOOLS } from '../src/main/mcp/tools/report-tools.js';
import {
  mcpHarness,
  resultData,
  settle,
  type McpHarness,
} from './helpers/mcp-fakes.js';

const open: McpHarness[] = [];

async function harness(): Promise<McpHarness> {
  const h = await mcpHarness(REPORT_TOOLS, { name: 'claude-code' });
  open.push(h);
  h.approve();
  await settle();
  return h;
}

async function call(
  h: McpHarness,
  args: Record<string, unknown>,
): Promise<{ data: unknown; isError: boolean }> {
  const result = await h.client.callTool({
    name: 'report_devbar_problem',
    arguments: args,
  });
  return { data: resultData(result), isError: result.isError === true };
}

describe('src/main/mcp/tools/report-tools.ts', () => {
  afterEach(async () => {
    await Promise.all(open.splice(0).map((h) => h.close()));
  });

  it('hands the draft to DevBar under the name the user approved, publishing nothing', async () => {
    const h = await harness();
    const { data, isError } = await call(h, {
      title: 'start falla',
      description: 'Error interno al arrancar un grupo vacío',
      steps: '1. start',
    });
    expect(isError).toBe(false);
    expect(h.proposals).toEqual([
      {
        client: 'Claude Code',
        title: 'start falla',
        description: 'Error interno al arrancar un grupo vacío',
        steps: '1. start',
      },
    ]);
    expect(JSON.stringify(data)).toContain('nothing has been published');
    // The audit names the tool's act, never the assistant's own text.
    expect(h.audit.list({ limit: 1 })[0]).toMatchObject({
      tool: 'report_devbar_problem',
      result: 'ok',
      target: 'DevBar',
    });
  });

  it('says so when DevBar takes no more reports from it for now', async () => {
    const h = await harness();
    h.proposalsAccepted.value = false;
    const { data, isError } = await call(h, {
      title: 't',
      description: 'd',
    });
    expect(isError).toBe(true);
    expect(String(data)).toContain('hace poco');
  });

  it('refuses an empty or oversized draft before DevBar sees it', async () => {
    const h = await harness();
    for (const args of [
      { title: '   ', description: 'd' },
      { title: 't', description: '' },
      { title: 'x'.repeat(121), description: 'd' },
      { title: 't', description: 'x'.repeat(4001) },
    ])
      expect((await call(h, args)).isError).toBe(true);
    expect(h.proposals).toEqual([]);
  });
});
