import { afterEach, describe, expect, it } from 'vitest';
import { ASK_TOOLS } from '../src/main/mcp/tools/ask-tools.js';
import { AUTONOMY_TOOLS } from '../src/main/mcp/tools/autonomy-tools.js';
import { dropQuestionsOfRevoked } from '../src/main/mcp/prompt-audit.js';
import {
  mcpHarness,
  resultData,
  settle,
  type McpHarness,
} from './helpers/mcp-fakes.js';

const open: McpHarness[] = [];

async function harness(): Promise<McpHarness> {
  const h = await mcpHarness([...ASK_TOOLS, ...AUTONOMY_TOOLS]);
  open.push(h);
  h.approve();
  await settle();
  return h;
}

const call = (h: McpHarness, name: string, args: Record<string, unknown>) =>
  h.client.callTool({ name, arguments: args });

describe('src/main/mcp/tools/ask-tools.ts', () => {
  afterEach(async () => {
    for (const h of open.splice(0)) await h.close();
  });

  it('opens a DevBar dialog and hands the answer over in a second call', async () => {
    const h = await harness();
    const first = resultData(
      await call(h, 'ask_user', {
        type: 'choice',
        message: '¿A qué entorno despliego?',
        options: ['staging', 'prod'],
        default: 'staging',
        timeout_seconds: 120,
        wait_seconds: 0,
      }),
    ) as { status: string; prompt_id: string };
    expect(first).toMatchObject({ status: 'waiting', answer: null });
    const [pending] = h.prompts.prompts();
    expect(pending).toMatchObject({
      id: first.prompt_id,
      kind: 'choice',
      options: ['staging', 'prod'],
      meta: { source: 'mcp_ask', verified: true },
    });
    h.prompts.answerPrompt(
      first.prompt_id,
      { decision: 'confirm', value: 'prod' },
      { kind: 'user' },
    );
    await settle();
    expect(
      resultData(
        await call(h, 'get_prompt_answer', {
          prompt_id: first.prompt_id,
          wait_seconds: 0,
        }),
      ),
    ).toEqual({
      status: 'answered',
      prompt_id: first.prompt_id,
      answer: 'prod',
      answered_by: 'user',
    });
  });

  it('reports a dialog that ran out with its default', async () => {
    const h = await harness();
    const { prompt_id } = resultData(
      await call(h, 'ask_user', {
        type: 'text',
        message: 'Nombre de la rama',
        default: 'main',
        wait_seconds: 0,
      }),
    ) as { prompt_id: string };
    h.prompts.answerPrompt(
      prompt_id,
      { decision: 'confirm', value: 'main' },
      { kind: 'timeout' },
    );
    await settle();
    expect(
      resultData(
        await call(h, 'get_prompt_answer', { prompt_id, wait_seconds: 0 }),
      ),
    ).toEqual({
      status: 'expired',
      prompt_id,
      answer: 'main',
      answered_by: null,
    });
    const logged = h.audit
      .list({})
      .filter((entry) => entry.tool === 'get_prompt_answer');
    expect(logged.map((entry) => entry.summary)).toEqual(['caducó: Responder']);
  });

  it('keeps its own questions out of every assistant’s autonomy', async () => {
    const h = await harness();
    h.clients.update(h.clients.list()[0]?.id ?? '', {
      autonomy: { enabled: true },
    });
    await settle();
    await call(h, 'ask_user', {
      type: 'confirm',
      message: '¿Sigo?',
      wait_seconds: 0,
    });
    expect(resultData(await call(h, 'list_pending', {}))).toMatchObject({
      items: [],
    });
  });

  it('refuses a malformed question and an unknown id', async () => {
    const h = await harness();
    const noOptions = await call(h, 'ask_user', {
      type: 'choice',
      message: 'x',
      wait_seconds: 0,
    });
    expect(noOptions.isError).toBe(true);
    const badDefault = await call(h, 'ask_user', {
      type: 'confirm',
      message: 'x',
      default: 'sí',
      wait_seconds: 0,
    });
    expect(badDefault.isError).toBe(true);
    const unknown = await call(h, 'get_prompt_answer', {
      prompt_id: 'nope',
      wait_seconds: 0,
    });
    expect(unknown.isError).toBe(true);
    expect(h.prompts.prompts()).toEqual([]);
  });

  it('answers in the same call when the user is quick', async () => {
    const h = await harness();
    const stop = h.prompts.onPromptsChange(() => {
      const [prompt] = h.prompts.prompts();
      if (prompt)
        h.prompts.answerPrompt(
          prompt.id,
          { decision: 'cancel' },
          { kind: 'user' },
        );
    });
    const result = resultData(
      await call(h, 'ask_user', { type: 'confirm', message: '¿Borro dist?' }),
    );
    stop();
    expect(result).toMatchObject({
      status: 'cancelled',
      answer: 'cancel',
      answered_by: 'user',
    });
  });

  it('takes down the questions of a client the user revokes', async () => {
    const h = await harness();
    dropQuestionsOfRevoked({ clients: h.clients, prompts: h.prompts });
    await call(h, 'ask_user', {
      type: 'text',
      message: '¿Rama?',
      timeout_seconds: 600,
      wait_seconds: 0,
    });
    expect(h.prompts.prompts()).toHaveLength(1);
    h.clients.update(h.clients.list()[0]?.id ?? '', { autonomy: {} });
    expect(h.prompts.prompts()).toHaveLength(1);
    h.clients.revoke(h.clients.list()[0]?.id ?? '');
    expect(h.prompts.prompts()).toEqual([]);
  });
});
