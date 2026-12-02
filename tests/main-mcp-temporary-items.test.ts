import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '../src/domain-types.js';
import { ENTITY_CONFIG_TOOLS } from '../src/main/mcp/tools/config-entity-tools.js';
import { WORKFLOW_CONFIG_TOOLS } from '../src/main/mcp/tools/config-workflow-tools.js';
import { makeAction, makeGroup, makePreScript } from './helpers/main-fakes.js';
import {
  fakeRuntime,
  mcpHarness,
  resultData,
  settle,
  type McpHarness,
} from './helpers/mcp-fakes.js';
import { temporaryStore as store } from './helpers/temporary-fakes.js';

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
        // Unless the assistant says otherwise, it goes when DevBar closes.
        until: 'devbar_closes',
      }),
    ]);
  });

  it('keeps an item that goes with DevBar when its session closes', async () => {
    const h = await harness();
    await created(h, 'create_command', {
      group: 'Back',
      name: 'Scratch',
      command: 'echo hi',
      temporary: true,
    });

    await h.close();

    const back = h.runtime.groups.find((g) => g.id === 'back');
    expect(back?.commands.map((c) => c.name)).toEqual(['Normal', 'Scratch']);
  });

  it('removes what the session created to end with it, without asking, and audits it', async () => {
    const h = await harness();
    await created(h, 'create_command', {
      group: 'Back',
      name: 'Scratch',
      command: 'echo hi',
      temporary: true,
      temporary_until: 'session_ends',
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
      summary: 'temporal: borrado por DevBar al terminar la sesión',
      undoToken: expect.any(String) as unknown,
    });
    const removal = h.audit.list({ limit: 1, temporary: true })[0];
    // The backup outlives the undo token: it holds the definition.
    expect(removal?.temporary).toEqual({
      kind: 'command',
      until: 'session_ends',
      backup: removal?.undoToken,
    });
    expect(JSON.parse(h.temporaryFile.content ?? '')).toEqual([]);
  });

  it('keeps when the assistant asked for it to go, deadlines as a time', async () => {
    const h = await harness();

    await created(h, 'create_action', {
      group: 'Back',
      name: 'Once',
      command: 'make',
      temporary: true,
      temporary_until: 'after_run',
      temporary_seconds: 600,
    });
    await created(h, 'create_workflow', {
      name: 'Nightly',
      temporary: true,
      temporary_until: 'after_time',
      temporary_seconds: 3600,
    });

    expect(JSON.parse(h.temporaryFile.content ?? '[]')).toEqual([
      expect.objectContaining({ until: 'after_run', seconds: 600 }),
      // The harness clock reads 1_000_000.
      expect.objectContaining({ until: 'after_time', dueAt: 4_600_000 }),
    ]);
  });

  it.each([
    [
      'create_group',
      'un grupo no se ejecuta por sí solo',
      { name: 'Tmp', folder: '/tmp', temporary_until: 'after_run' },
    ],
    [
      'create_prescript',
      'un pre-script no se ejecuta por sí solo',
      {
        group: 'Back',
        name: 'Seed',
        command: 'seed',
        temporary_until: 'after_run',
      },
    ],
    [
      'create_command',
      'necesita temporary_seconds',
      {
        group: 'Back',
        name: 'Dev',
        command: 'dev',
        temporary_until: 'after_time',
      },
    ],
    [
      'create_command',
      'temporary_seconds no vale con temporary_until "devbar_closes"',
      { group: 'Back', name: 'Dev', command: 'dev', temporary_seconds: 60 },
    ],
    [
      'create_workflow',
      'temporary_seconds no vale con temporary_until "session_ends"',
      { name: 'W', temporary_until: 'session_ends', temporary_seconds: 60 },
    ],
  ])('refuses %s with «%s», before asking', async (name, error, args) => {
    const h = await harness();

    const result = await h.client.callTool({
      name,
      arguments: { ...args, temporary: true },
    });

    expect(result.isError).toBe(true);
    expect(String(resultData(result))).toContain(error);
    expect(h.requests).toEqual([]);
  });

  it('refuses a lifetime for an item that is not temporary', async () => {
    const h = await harness();

    const result = await h.client.callTool({
      name: 'create_command',
      arguments: {
        group: 'Back',
        name: 'Dev',
        command: 'dev',
        temporary_until: 'session_ends',
      },
    });

    expect(resultData(result)).toBe(
      'temporary_until y temporary_seconds solo valen con temporary: true',
    );
    expect(h.requests).toEqual([]);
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
      until: 'session_ends',
    });
    temporary.add({
      slice: { kind: 'action', groupId: 'tmp', id: 'a1' },
      session: 's1',
      clientId: 'c1',
      clientName: 'Claude Code',
      until: 'session_ends',
    });

    await temporary.sessionClosed('s1');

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
      until: 'session_ends',
    });
    temporary.add({
      slice: { kind: 'command', groupId: 'front', id: 'vite' },
      session: 's2',
      clientId: 'c1',
      clientName: 'Claude Code',
      until: 'session_ends',
    });

    await temporary.sessionClosed('s1');

    expect(runtime.groups.map((g) => g.commands.length)).toEqual([0, 1]);
    expect(JSON.parse(file.content)).toEqual([
      expect.objectContaining({ session: 's2' }),
    ]);
  });

  it('sweeps what a previous run left behind', async () => {
    const runtime = fakeRuntime();
    const { temporary, file } = store(runtime, [
      { slice: { kind: 'command', groupId: 'front', id: 'vite' } },
    ]);

    await temporary.launch();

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
      { slice: { kind: 'prescript', groupId: 'tmp', id: 'p1' } },
      { slice: { kind: 'group', groupId: 'tmp' } },
    ]);

    await temporary.launch();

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
      { slice: { kind: 'prescript', groupId: 'g', id: 'p1' } },
      { slice: { kind: 'workflow', id: 'wf-normal' } },
    ]);

    await temporary.launch();

    expect(runtime.workflows).toEqual([]);
    expect(runtime.groups[0]?.preScripts).toEqual([]);
  });

  it('still removes what it can when its list cannot be written', async () => {
    const runtime = fakeRuntime();
    const { temporary } = store(
      runtime,
      [{ slice: { kind: 'command', groupId: 'front', id: 'vite' } }],
      { saveFails: true },
    );

    // A sweep that threw would keep MCP from starting or stopping.
    await expect(temporary.launch()).resolves.toBeUndefined();
    expect(runtime.groups.find((g) => g.id === 'front')?.commands).toEqual([]);
  });

  it('never throws when the app cannot even be read', async () => {
    const runtime = fakeRuntime();
    const { temporary, port } = store(runtime, [
      { slice: { kind: 'command', groupId: 'front', id: 'vite' } },
    ]);
    port.snapshot = () => {
      throw new Error('config unreadable');
    };

    await expect(temporary.launch()).resolves.toBeUndefined();
  });

  it('lists what is temporary and who made it, and says when that changes', async () => {
    const runtime = fakeRuntime();
    const { temporary, pushes } = store(runtime, [
      {
        slice: { kind: 'command', groupId: 'front', id: 'vite' },
        until: 'after_run',
        seconds: 600,
        dueAt: 2_000_000,
      },
      { slice: { kind: 'group', groupId: 'back' } },
    ]);
    // When each goes, for the windows to say.
    expect(temporary.list()).toEqual([
      {
        kind: 'command',
        groupId: 'front',
        id: 'vite',
        client: 'Claude Code',
        until: 'after_run',
        seconds: 600,
        dueAt: 2_000_000,
      },
      {
        kind: 'group',
        groupId: 'back',
        id: 'back',
        client: 'Claude Code',
        until: 'session_ends',
      },
    ]);
    temporary.add({
      slice: { kind: 'workflow', id: 'wf1' },
      session: 's2',
      clientId: 'c2',
      clientName: 'Codex',
      until: 'session_ends',
    });
    expect(pushes.at(-1)).toContainEqual({
      kind: 'workflow',
      groupId: null,
      id: 'wf1',
      client: 'Codex',
      until: 'session_ends',
    });
    await temporary.sessionClosed('s2');
    expect(pushes.at(-1)).toHaveLength(2);
  });

  it('skips, silently, an item that was already deleted', async () => {
    const runtime = fakeRuntime();
    const { temporary, port, audit, file } = store(runtime, [
      { slice: { kind: 'command', groupId: 'back', id: 'gone' } },
      { slice: { kind: 'workflow', id: 'gone-too' } },
    ]);

    await temporary.launch();

    expect(port.invocations).toEqual([]);
    expect(audit.list({ limit: 10 })).toEqual([]);
    expect(JSON.parse(file.content)).toEqual([]);
  });
});
