import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '../src/domain-types.js';
import { createAuditLog } from '../src/main/mcp/audit-log.js';
import { createConfigChanges } from '../src/main/mcp/config-changes.js';
import {
  createTemporaryItems,
  type TemporaryItem,
  type TemporarySlice,
} from '../src/main/mcp/temporary-items.js';
import { ENTITY_CONFIG_TOOLS } from '../src/main/mcp/tools/config-entity-tools.js';
import { WORKFLOW_CONFIG_TOOLS } from '../src/main/mcp/tools/config-workflow-tools.js';
import { makeAction, makeGroup, makePreScript } from './helpers/main-fakes.js';
import {
  fakeConfigPort,
  fakeRuntime,
  mcpHarness,
  settle,
  type FakeRuntime,
  type McpHarness,
} from './helpers/mcp-fakes.js';

const open: McpHarness[] = [];

async function harness(): Promise<McpHarness> {
  const h = await mcpHarness([
    ...ENTITY_CONFIG_TOOLS,
    ...WORKFLOW_CONFIG_TOOLS,
  ]);
  open.push(h);
  h.approve({ config: true });
  await settle();
  return h;
}

/** Calls a tool and approves the diff it asks about. */
async function created(
  h: McpHarness,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const asked = h.requests.length;
  const pending = h.client.callTool({ name, arguments: args });
  for (let i = 0; i < 20 && h.requests.length === asked; i++) await settle();
  const request = h.requests.at(-1);
  if (!request || h.requests.length === asked)
    throw new Error('nothing was asked');
  h.desk.answer(request.id, 'apply');
  await pending;
}

function workflowRunning(groupId: string, scriptId: string): Workflow {
  return {
    id: 'wf-normal',
    name: 'Normal',
    enabled: true,
    hidden: false,
    trigger: { kind: 'manual', confirm: false },
    graph: {
      blocks: [
        {
          id: 'b1',
          scripts: [{ groupId, scriptId }],
          x: 0,
          y: 0,
          requireAll: true,
        },
      ],
      edges: [{ from: 'trigger', to: 'b1' }],
    },
  };
}

/** The store over a fake app, starting from what a previous run left. */
function store(
  runtime: FakeRuntime,
  leftover: TemporarySlice[] = [],
  { saveFails = false } = {},
) {
  const port = fakeConfigPort(runtime);
  const audit = createAuditLog({
    load: () => null,
    append: () => undefined,
    rewrite: () => undefined,
    now: () => 1,
    newId: () => String(Math.random()),
    retentionDays: () => 30,
    published: () => undefined,
    refreshed: () => undefined,
  });
  const pushes: unknown[] = [];
  const file = {
    content: JSON.stringify(
      leftover.map((slice): TemporaryItem => ({
        slice,
        session: 'old',
        clientId: 'c1',
        clientName: 'Claude Code',
      })),
    ),
  };
  const temporary = createTemporaryItems({
    load: () => file.content,
    save: (content) => {
      if (saveFails) throw new Error('EACCES: temporary.json');
      file.content = content;
    },
    changes: createConfigChanges(port),
    audit,
    changed: (marks) => pushes.push(marks),
  });
  return { temporary, port, audit, file, pushes };
}

describe('src/main/mcp/temporary-items.ts', () => {
  afterEach(async () => {
    for (const h of open.splice(0)) await h.close();
  });

  it('tracks an item created with temporary: true, and only that one', async () => {
    const h = await harness();

    await created(h, 'create_command', {
      group: 'Back',
      name: 'Scratch',
      command: 'echo hi',
      temporary: true,
    });
    await created(h, 'create_command', {
      group: 'Back',
      name: 'Keeper',
      command: 'echo keep',
    });

    const scratch = h.runtime.groups[0]?.commands.find(
      (c) => c.name === 'Scratch',
    );
    expect(JSON.parse(h.temporaryFile.content ?? '[]')).toEqual([
      expect.objectContaining({
        slice: { kind: 'command', groupId: 'back', id: scratch?.id },
        clientName: 'Claude Code',
      }),
    ]);
  });

  it('removes what the session created when it closes, without asking, and audits it', async () => {
    const h = await harness();
    await created(h, 'create_command', {
      group: 'Back',
      name: 'Scratch',
      command: 'echo hi',
      temporary: true,
    });
    await created(h, 'create_action', {
      group: 'Back',
      name: 'Keeper',
      command: 'echo keep',
    });
    const asked = h.requests.length;

    await h.close();

    const back = h.runtime.groups.find((g) => g.id === 'back');
    expect(back?.commands.map((c) => c.name)).toEqual(['Normal']);
    expect(back?.actions.map((a) => a.name)).toEqual(['Keeper']);
    expect(h.requests).toHaveLength(asked);
    expect(
      h.audit.list({ limit: 10 }).find((e) => e.tool === 'delete_command'),
    ).toMatchObject({
      tool: 'delete_command',
      target: 'Back › Scratch',
      result: 'ok',
      undoToken: expect.any(String) as unknown,
    });
    expect(JSON.parse(h.temporaryFile.content ?? '')).toEqual([]);
  });

  it('removes a temporary group with everything in it in one go', async () => {
    const runtime = fakeRuntime([
      makeGroup({
        id: 'tmp',
        name: 'Tmp',
        actions: [makeAction({ id: 'a1' })],
      }),
    ]);
    const { temporary, port } = store(runtime);
    temporary.add({
      slice: { kind: 'group', groupId: 'tmp' },
      session: 's1',
      clientId: 'c1',
      clientName: 'Claude Code',
    });
    temporary.add({
      slice: { kind: 'action', groupId: 'tmp', id: 'a1' },
      session: 's1',
      clientId: 'c1',
      clientName: 'Claude Code',
    });

    await temporary.sweep('s1');

    expect(runtime.groups).toEqual([]);
    expect(port.invocations.map((i) => i.channel)).toEqual(['groups:delete']);
  });

  it("leaves another session's items alone", async () => {
    const runtime = fakeRuntime();
    const { temporary, file } = store(runtime);
    temporary.add({
      slice: { kind: 'command', groupId: 'back', id: 'normal' },
      session: 's1',
      clientId: 'c1',
      clientName: 'Claude Code',
    });
    temporary.add({
      slice: { kind: 'command', groupId: 'front', id: 'vite' },
      session: 's2',
      clientId: 'c1',
      clientName: 'Claude Code',
    });

    await temporary.sweep('s1');

    expect(runtime.groups.map((g) => g.commands.length)).toEqual([0, 1]);
    expect(JSON.parse(file.content)).toEqual([
      expect.objectContaining({ session: 's2' }),
    ]);
  });

  it('sweeps what a previous run left behind', async () => {
    const runtime = fakeRuntime();
    const { temporary, file } = store(runtime, [
      { kind: 'command', groupId: 'front', id: 'vite' },
    ]);

    await temporary.sweep();

    expect(runtime.groups.find((g) => g.id === 'front')?.commands).toEqual([]);
    expect(runtime.groups.find((g) => g.id === 'back')?.commands).toHaveLength(
      1,
    );
    expect(JSON.parse(file.content)).toEqual([]);
  });

  it('keeps a pre-script a non-temporary workflow uses, and stops tracking it', async () => {
    const runtime = fakeRuntime([
      makeGroup({
        id: 'tmp',
        name: 'Tmp',
        preScripts: [makePreScript({ id: 'p1', name: 'Seed' })],
      }),
    ]);
    runtime.workflows = [workflowRunning('tmp', 'p1')];
    const { temporary, port, file } = store(runtime, [
      { kind: 'prescript', groupId: 'tmp', id: 'p1' },
      { kind: 'group', groupId: 'tmp' },
    ]);

    await temporary.sweep();

    expect(runtime.groups[0]?.preScripts.map((p) => p.id)).toEqual(['p1']);
    expect(port.invocations).toEqual([]);
    expect(JSON.parse(file.content)).toEqual([]);
  });

  it('removes a pre-script whose only workflow is temporary too', async () => {
    const runtime = fakeRuntime([
      makeGroup({
        id: 'g',
        name: 'G',
        preScripts: [makePreScript({ id: 'p1' })],
      }),
    ]);
    runtime.workflows = [workflowRunning('g', 'p1')];
    const { temporary } = store(runtime, [
      { kind: 'prescript', groupId: 'g', id: 'p1' },
      { kind: 'workflow', id: 'wf-normal' },
    ]);

    await temporary.sweep();

    expect(runtime.workflows).toEqual([]);
    expect(runtime.groups[0]?.preScripts).toEqual([]);
  });

  it('still removes what it can when its list cannot be written', async () => {
    const runtime = fakeRuntime();
    const { temporary } = store(
      runtime,
      [{ kind: 'command', groupId: 'front', id: 'vite' }],
      { saveFails: true },
    );

    // A sweep that threw would keep MCP from starting or stopping.
    await expect(temporary.sweep()).resolves.toBeUndefined();
    expect(runtime.groups.find((g) => g.id === 'front')?.commands).toEqual([]);
  });

  it('never throws when the app cannot even be read', async () => {
    const runtime = fakeRuntime();
    const { temporary, port } = store(runtime, [
      { kind: 'command', groupId: 'front', id: 'vite' },
    ]);
    port.snapshot = () => {
      throw new Error('config unreadable');
    };

    await expect(temporary.sweep()).resolves.toBeUndefined();
  });

  it('lists what is temporary and who made it, and says when that changes', async () => {
    const runtime = fakeRuntime();
    const { temporary, pushes } = store(runtime, [
      { kind: 'command', groupId: 'front', id: 'vite' },
      { kind: 'group', groupId: 'back' },
    ]);
    expect(temporary.list()).toEqual([
      { kind: 'command', groupId: 'front', id: 'vite', client: 'Claude Code' },
      { kind: 'group', groupId: 'back', id: 'back', client: 'Claude Code' },
    ]);
    temporary.add({
      slice: { kind: 'workflow', id: 'wf1' },
      session: 's2',
      clientId: 'c2',
      clientName: 'Codex',
    });
    expect(pushes.at(-1)).toContainEqual({
      kind: 'workflow',
      groupId: null,
      id: 'wf1',
      client: 'Codex',
    });
    await temporary.sweep('s2');
    expect(pushes.at(-1)).toHaveLength(2);
  });

  it('skips, silently, an item that was already deleted', async () => {
    const runtime = fakeRuntime();
    const { temporary, port, audit, file } = store(runtime, [
      { kind: 'command', groupId: 'back', id: 'gone' },
      { kind: 'workflow', id: 'gone-too' },
    ]);

    await temporary.sweep();

    expect(port.invocations).toEqual([]);
    expect(audit.list({ limit: 10 })).toEqual([]);
    expect(JSON.parse(file.content)).toEqual([]);
  });
});
