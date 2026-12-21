import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '../src/domain-types.js';
import type { TemporaryLifetime } from '../src/ipc-contract/mcp-api.js';
import type { TemporarySlice } from '../src/main/mcp/temporary-items.js';
import { ENTITY_CONFIG_TOOLS } from '../src/main/mcp/tools/config-entity-tools.js';
import { WORKFLOW_CONFIG_TOOLS } from '../src/main/mcp/tools/config-workflow-tools.js';
import {
  makeAction,
  makeCommand,
  makeGroup,
  makePreScript,
} from './helpers/main-fakes.js';
import {
  fakeRuntime,
  mcpHarness,
  resultData,
  settle,
  type FakeRuntime,
  type McpHarness,
} from './helpers/mcp-fakes.js';
import { defaultCommandNode } from '../src/pipeline-graph.js';
import { drained, temporaryStore as store } from './helpers/temporary-fakes.js';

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

function calling(
  id: string,
  scripts: Workflow['graph']['blocks'][number]['scripts'],
): Workflow {
  return {
    ...workflowRunning('g', 'unused'),
    id,
    name: id,
    graph: {
      blocks: [{ id: 'b1', scripts, x: 0, y: 0, requireAll: true }],
      edges: [{ from: 'trigger', to: 'b1' }],
    },
  };
}

/** Something session s1 of Claude Code made temporary. */
function temp(
  slice: TemporarySlice,
  until: TemporaryLifetime,
  seconds?: number,
) {
  return {
    slice,
    session: 's1',
    clientId: 'c1',
    clientName: 'Claude Code',
    until,
    ...(seconds === undefined ? {} : { seconds }),
  };
}

/** Group G with pre-script P, which workflow wf-normal runs. */
function usedPreScript() {
  const runtime = fakeRuntime([
    makeGroup({
      id: 'g',
      name: 'G',
      preScripts: [makePreScript({ id: 'p1' })],
    }),
  ]);
  runtime.workflows = [workflowRunning('g', 'p1')];
  return runtime;
}

const PRESCRIPT: TemporarySlice = { kind: 'prescript', groupId: 'g', id: 'p1' };
const WORKFLOW: TemporarySlice = { kind: 'workflow', id: 'wf-normal' };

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
    // The backup outlives the undo token: it holds the definition. The
    // group outlives the backup, for who may still see it.
    expect(removal?.temporary).toEqual({
      kind: 'command',
      until: 'session_ends',
      backup: removal?.undoToken,
      groupId: 'back',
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
    // Only if nothing uses it once its services stopped.
    expect(port.invocations).toEqual([
      { channel: 'groups:delete', payload: { groupId: 'tmp', ifUnused: true } },
    ]);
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

  it('removes at once what goes with a session that already closed', async () => {
    const runtime = fakeRuntime();
    const h = store(runtime);
    await h.temporary.sessionClosed('s1');

    // Approved after the assistant hung up.
    h.temporary.add(
      temp({ kind: 'command', groupId: 'front', id: 'vite' }, 'session_ends'),
    );
    h.temporary.add(
      temp({ kind: 'command', groupId: 'back', id: 'normal' }, 'devbar_closes'),
    );
    await drained();

    expect(runtime.groups.find((g) => g.id === 'front')?.commands).toEqual([]);
    expect(h.temporary.list().map((m) => m.until)).toEqual(['devbar_closes']);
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

  describe('an action, a command or a workflow that workflows run', () => {
    function chain(): FakeRuntime {
      const runtime = fakeRuntime([
        makeGroup({
          id: 'g',
          name: 'G',
          commands: [makeCommand({ id: 'c1' })],
          actions: [makeAction({ id: 'a1' })],
        }),
      ]);
      runtime.workflows = [
        calling('wf-serve', [defaultCommandNode('g', 'c1')]),
        calling('wf-build', [{ kind: 'action', groupId: 'g', actionId: 'a1' }]),
        calling('wf-night', [{ kind: 'workflow', workflowId: 'wf-build' }]),
      ];
      return runtime;
    }

    const ids = (runtime: FakeRuntime) => runtime.workflows.map((w) => w.id);

    it.each<[string, TemporarySlice]>([
      ['a command', { kind: 'command', groupId: 'g', id: 'c1' }],
      ['an action', { kind: 'action', groupId: 'g', id: 'a1' }],
      ['a workflow', { kind: 'workflow', id: 'wf-build' }],
    ])(
      'keeps %s a non-temporary workflow runs, and stops tracking it',
      async (_what, slice) => {
        const runtime = chain();
        const { temporary, port, file } = store(runtime, [{ slice }]);

        await temporary.launch();

        expect(runtime.groups[0]?.commands).toHaveLength(1);
        expect(runtime.groups[0]?.actions).toHaveLength(1);
        expect(ids(runtime)).toEqual(['wf-serve', 'wf-build', 'wf-night']);
        expect(port.invocations).toEqual([]);
        expect(JSON.parse(file.content)).toEqual([]);
      },
    );

    it('removes a command whose only workflow is temporary too', async () => {
      const runtime = chain();
      const { temporary } = store(runtime, [
        { slice: { kind: 'command', groupId: 'g', id: 'c1' } },
        { slice: { kind: 'workflow', id: 'wf-serve' } },
      ]);

      await temporary.launch();

      expect(ids(runtime)).toEqual(['wf-build', 'wf-night']);
      expect(runtime.groups[0]?.commands).toEqual([]);
    });

    it('removes a called workflow after its temporary caller, in one sweep', async () => {
      const runtime = chain();
      const { temporary, port } = store(runtime, [
        { slice: { kind: 'workflow', id: 'wf-build' } },
        { slice: { kind: 'workflow', id: 'wf-night' } },
      ]);

      await temporary.launch();

      expect(ids(runtime)).toEqual(['wf-serve']);
      expect(
        port.invocations.map(
          (i) => (i.payload as { workflowId: string }).workflowId,
        ),
      ).toEqual(['wf-night', 'wf-build']);
      expect(temporary.list()).toEqual([]);
    });

    it('lets a called workflow wait for its temporary caller', async () => {
      const runtime = chain();
      const h = store(runtime);
      h.temporary.add(
        temp({ kind: 'workflow', id: 'wf-build' }, 'session_ends'),
      );
      h.temporary.add(
        temp({ kind: 'workflow', id: 'wf-night' }, 'devbar_closes'),
      );

      await h.temporary.sessionClosed('s1');
      expect(ids(runtime)).toEqual(['wf-serve', 'wf-build', 'wf-night']);
      expect(h.temporary.list().map((m) => m.deferred)).toEqual([
        true,
        undefined,
      ]);

      await h.temporary.quit();
      expect(ids(runtime)).toEqual(['wf-serve']);
      expect(h.temporary.list()).toEqual([]);
    });
  });

  describe('a workflow saved while the sweep removes something else', () => {
    /** Group «tmp» (pre-script p1, action a2), and an action elsewhere:
     *  while the sweep removes that one, a non-temporary workflow that runs
     *  p1 is saved. */
    function savedMeanwhile(...leftover: TemporarySlice[]) {
      const runtime = fakeRuntime([
        makeGroup({
          id: 'other',
          name: 'Other',
          actions: [makeAction({ id: 'a1' })],
        }),
        makeGroup({
          id: 'tmp',
          name: 'Tmp',
          actions: [makeAction({ id: 'a2' })],
          preScripts: [makePreScript({ id: 'p1' })],
        }),
      ]);
      const h = store(runtime, [
        { slice: { kind: 'action', groupId: 'other', id: 'a1' } },
        ...leftover.map((slice) => ({ slice })),
      ]);
      const invoke = h.port.invoke.bind(h.port);
      h.port.invoke = (channel, payload) => {
        if (channel === 'actions:delete')
          runtime.workflows = [workflowRunning('tmp', 'p1')];
        return invoke(channel, payload);
      };
      return { runtime, ...h };
    }

    it.each([
      ['group', { kind: 'group', groupId: 'tmp' }],
      ['pre-script', { kind: 'prescript', groupId: 'tmp', id: 'p1' }],
    ] satisfies [string, TemporarySlice][])(
      'keeps the %s that workflow runs, for good',
      async (_what, slice) => {
        const { runtime, temporary, port } = savedMeanwhile(slice);

        await temporary.launch();

        const tmp = runtime.groups.find((g) => g.id === 'tmp');
        expect(tmp?.preScripts.map((p) => p.id)).toEqual(['p1']);
        expect(port.invocations.map((i) => i.channel)).toEqual([
          'actions:delete',
        ]);
        expect(temporary.list()).toEqual([]);
      },
    );

    it('removes on its own, in the same sweep, what was to go with the group', async () => {
      const { runtime, temporary, port } = savedMeanwhile(
        { kind: 'group', groupId: 'tmp' },
        { kind: 'action', groupId: 'tmp', id: 'a2' },
      );

      await temporary.launch();

      expect(temporary.list()).toEqual([]);
      const tmp = runtime.groups.find((g) => g.id === 'tmp');
      expect(tmp?.actions).toEqual([]);
      expect(tmp?.preScripts.map((p) => p.id)).toEqual(['p1']);
      expect(port.invocations.map((i) => i.channel)).toEqual([
        'actions:delete',
        'actions:delete',
      ]);
    });

    /** Temporary group «tmp», and `children` of it: `saved` runs while the
     *  first groups:delete stops its services, before that handler checks
     *  the workflows. */
    function savedWhileStopping(
      saved: (h: ReturnType<typeof store>) => void,
      ...children: TemporarySlice[]
    ) {
      const runtime = fakeRuntime([
        makeGroup({
          id: 'tmp',
          name: 'Tmp',
          commands: [makeCommand({ id: 'dev' })],
          preScripts: [makePreScript({ id: 'p1' })],
        }),
      ]);
      const h = store(runtime, [
        { slice: { kind: 'group', groupId: 'tmp' } },
        ...children.map((slice) => ({ slice })),
      ]);
      const invoke = h.port.invoke.bind(h.port);
      let pending = true;
      h.port.invoke = (channel, payload) => {
        if (channel === 'groups:delete' && pending) {
          pending = false;
          saved(h);
        }
        return invoke(channel, payload);
      };
      return { runtime, ...h };
    }

    it('keeps for good the group a workflow saved while it stops runs', async () => {
      const h = savedWhileStopping(({ port }) => {
        void port.invoke('workflows:save', {
          workflow: workflowRunning('tmp', 'p1'),
        });
      });

      await h.temporary.launch();

      expect(h.runtime.groups.map((g) => g.id)).toEqual(['tmp']);
      expect(h.temporary.list()).toEqual([]);
      // Kept, as if the sweep had seen it: no removal, failed or undoable.
      expect(h.audit.list({ limit: 10 })).toEqual([]);
    });

    it('then removes on their own what was to go with that group, as their rules say', async () => {
      const h = savedWhileStopping(
        ({ port }) => {
          void port.invoke('workflows:save', {
            workflow: workflowRunning('tmp', 'p1'),
          });
        },
        { kind: 'command', groupId: 'tmp', id: 'dev' },
        { kind: 'prescript', groupId: 'tmp', id: 'p1' },
      );

      await h.temporary.launch();

      const [tmp] = h.runtime.groups;
      expect(tmp?.commands).toEqual([]);
      // The workflow saved runs it: kept, and no longer temporary.
      expect(tmp?.preScripts.map((p) => p.id)).toEqual(['p1']);
      expect(h.temporary.list()).toEqual([]);
    });

    it('lets that group wait when the workflow saved is temporary', async () => {
      const h = savedWhileStopping(({ port, temporary }) => {
        void port.invoke('workflows:save', {
          workflow: workflowRunning('tmp', 'p1'),
        });
        temporary.add(temp(WORKFLOW, 'devbar_closes'));
      });

      await h.temporary.launch();

      expect(h.runtime.groups.map((g) => g.id)).toEqual(['tmp']);
      expect(h.temporary.list()).toEqual([
        expect.objectContaining({ kind: 'group', deferred: true }),
        expect.objectContaining({ kind: 'workflow' }),
      ]);
      expect(h.audit.list({ limit: 10 })).toEqual([]);
      // It goes with that workflow.
      await h.temporary.quit();
      expect(h.runtime.workflows).toEqual([]);
      expect(h.runtime.groups).toEqual([]);
    });
  });

  describe('a pre-script or group only temporary workflows use', () => {
    it('waits, at its own deadline, for the workflow that uses it', async () => {
      const runtime = usedPreScript();
      const h = store(runtime);
      await h.temporary.launch();
      h.temporary.add(temp(PRESCRIPT, 'after_time', 3600));
      h.clock.now += 5000;
      h.temporary.add(temp(WORKFLOW, 'after_time', 3600));

      h.clock.advance(3_595_000);
      await drained();

      expect(runtime.groups[0]?.preScripts.map((p) => p.id)).toEqual(['p1']);
      expect(h.temporary.list()[0]).toMatchObject({
        kind: 'prescript',
        deferred: true,
      });
      // No deadline of its own left: the timer waits for the workflow's.
      expect(h.written()[0]).not.toHaveProperty('dueAt');
      expect(h.clock.timers.map((t) => t.ms)).toEqual([5000]);

      h.clock.advance(5000);
      await drained();
      expect(runtime.workflows).toEqual([]);
      expect(runtime.groups[0]?.preScripts).toEqual([]);
      expect(h.temporary.list()).toEqual([]);
    });

    it.each<[string, TemporarySlice]>([
      ['a pre-script', PRESCRIPT],
      ['a group', { kind: 'group', groupId: 'g' }],
    ])(
      'removes %s together with the last workflow that used it',
      async (_what, slice) => {
        const runtime = usedPreScript();
        const h = store(runtime);
        h.temporary.add(temp(slice, 'session_ends'));
        h.temporary.add(temp(WORKFLOW, 'devbar_closes'));

        await h.temporary.sessionClosed('s1');
        expect(runtime.groups[0]?.preScripts.map((p) => p.id)).toEqual(['p1']);
        expect(h.temporary.list().map((m) => m.deferred)).toEqual([
          true,
          undefined,
        ]);

        await h.temporary.quit();
        expect(runtime.workflows).toEqual([]);
        expect(runtime.groups.flatMap((g) => g.preScripts)).toEqual([]);
        expect(h.temporary.list()).toEqual([]);
      },
    );

    it('still waits for the workflow after a restart', async () => {
      const runtime = usedPreScript();
      const h = store(runtime, [
        { slice: PRESCRIPT, until: 'after_time', deferred: true },
        { slice: WORKFLOW, until: 'after_time', dueAt: 1_060_000 },
      ]);

      await h.temporary.launch();
      expect(runtime.groups[0]?.preScripts).toHaveLength(1);
      expect(h.temporary.list()[0]).toEqual({
        kind: 'prescript',
        groupId: 'g',
        id: 'p1',
        client: 'Claude Code',
        until: 'after_time',
        deferred: true,
      });

      h.clock.advance(60_000);
      await drained();
      expect(runtime.groups[0]?.preScripts).toEqual([]);
    });

    it('wakes up every minute without reading or writing anything until something is due', async () => {
      const runtime = usedPreScript();
      const h = store(runtime, [
        { slice: PRESCRIPT, until: 'after_time', deferred: true },
        { slice: WORKFLOW, until: 'after_time', dueAt: 4_600_000 },
      ]);
      await h.temporary.launch();
      const read = h.port.snapshot.bind(h.port);
      let reads = 0;
      h.port.snapshot = () => {
        reads++;
        return read();
      };
      const pushes = h.pushes.length;

      h.clock.advance(60_000);
      await drained();

      expect(reads).toBe(0);
      expect(h.pushes).toHaveLength(pushes);
      expect(h.clock.timers.map((t) => t.ms)).toEqual([60_000]);
    });

    it('keeps it for good when the workflow that uses it fails to go', async () => {
      const runtime = usedPreScript();
      const h = store(runtime);
      h.temporary.add(temp(PRESCRIPT, 'session_ends'));
      h.temporary.add(temp(WORKFLOW, 'session_ends'));
      // The workflow goes first: its removal is the one that fails.
      h.port.failNext = { ok: false, error: 'workflow busy' };

      await h.temporary.sessionClosed('s1');

      expect(runtime.workflows.map((w) => w.id)).toEqual(['wf-normal']);
      expect(runtime.groups[0]?.preScripts.map((p) => p.id)).toEqual(['p1']);
      expect(h.temporary.list()).toEqual([]);
    });

    it('stops tracking it, and keeps it, once a non-temporary workflow uses it too', async () => {
      const runtime = usedPreScript();
      const h = store(runtime);
      h.temporary.add(temp(PRESCRIPT, 'session_ends'));
      h.temporary.add(temp(WORKFLOW, 'devbar_closes'));
      await h.temporary.sessionClosed('s1');
      runtime.workflows.push({ ...workflowRunning('g', 'p1'), id: 'wf-kept' });

      await h.temporary.quit();

      expect(runtime.workflows.map((w) => w.id)).toEqual(['wf-kept']);
      expect(runtime.groups[0]?.preScripts.map((p) => p.id)).toEqual(['p1']);
      expect(h.temporary.list()).toEqual([]);
    });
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
