import { afterEach, describe, expect, it } from 'vitest';
import type { TemporaryLifetime } from '../src/ipc-contract/mcp-api.js';
import type { AuditDraft } from '../src/main/mcp/audit-log.js';
import type { TemporarySlice } from '../src/main/mcp/temporary-items.js';
import { TEMPORARY_TOOLS } from '../src/main/mcp/tools/temporary-tools.js';
import { makeCommand, makeGroup } from './helpers/main-fakes.js';
import {
  fakeRuntime,
  mcpHarness,
  resultData,
  settle,
  type McpHarness,
} from './helpers/mcp-fakes.js';

const open: McpHarness[] = [];
const SECRET = 'hunter2-secret';

/** Back holds a command whose env and command line carry a secret. */
async function harness(): Promise<McpHarness> {
  const runtime = fakeRuntime([
    makeGroup({
      id: 'back',
      name: 'Back',
      commands: [
        makeCommand({
          id: 'deploy',
          name: 'Deploy',
          command: `deploy --token ${SECRET}`,
          env: [{ key: 'DEPLOY_TOKEN', value: SECRET, enabled: true }],
        }),
        makeCommand({ id: 'vite', name: 'Vite', command: 'pnpm dev' }),
      ],
    }),
    makeGroup({ id: 'front', name: 'Front' }),
  ]);
  const h = await mcpHarness(TEMPORARY_TOOLS, { runtime });
  open.push(h);
  h.approve({ read: true });
  await settle();
  return h;
}

const clientId = (h: McpHarness): string => h.clients.list()[0]?.id ?? '';

/** Something this client (or another) made temporary, removed at launch. */
function removedAtLaunch(
  h: McpHarness,
  items: {
    slice: TemporarySlice;
    until?: TemporaryLifetime;
    client?: string;
  }[],
): Promise<void> {
  for (const { slice, until = 'devbar_closes', client } of items)
    h.temporary.add({
      slice,
      session: 's1',
      clientId: client ?? clientId(h),
      clientName: 'Claude Code',
      until,
    });
  return h.temporary.launch();
}

const history = async (h: McpHarness, args: Record<string, unknown> = {}) =>
  resultData(
    await h.client.callTool({
      name: 'list_removed_temporary_items',
      arguments: args,
    }),
  ) as Record<string, unknown>[];

const deploy: TemporarySlice = {
  kind: 'command',
  groupId: 'back',
  id: 'deploy',
};
const vite: TemporarySlice = { kind: 'command', groupId: 'back', id: 'vite' };

describe('src/main/mcp/tools/temporary-tools.ts', () => {
  afterEach(async () => {
    for (const h of open.splice(0)) await h.close();
  });

  it("lists this client's removed temporary items, with when, why and what they were", async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy, until: 'session_ends' }]);

    expect(await history(h)).toEqual([
      {
        removedAt: new Date(1_000_000).toISOString(),
        kind: 'command',
        target: 'Back › Deploy',
        temporary_until: 'session_ends',
        definition: expect.objectContaining({
          group: { id: 'back', name: 'Back' },
          id: 'deploy',
          name: 'Deploy',
        }) as unknown,
      },
    ]);
  });

  it("never shows another client's removals", async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy, client: 'someone-else' }]);

    expect(await history(h)).toEqual([]);
  });

  it('hides secrets in the definition as list_groups does, unless the client reads them', async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy }]);

    expect(JSON.stringify(await history(h))).not.toContain(SECRET);

    h.clients.update(clientId(h), { redactSecrets: false });
    expect(JSON.stringify(await history(h))).toContain(SECRET);
  });

  it('keeps the entry without its definition once the backup is gone', async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy }]);
    h.port.backups.clear();

    expect(await history(h)).toEqual([
      expect.objectContaining({ target: 'Back › Deploy', definition: null }),
    ]);
  });

  it('finds by name or group, as many as asked', async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy }, { slice: vite }]);

    const targets = async (args: Record<string, unknown>) =>
      (await history(h, args)).map((item) => item.target);
    expect(await targets({ query: 'VITE' })).toEqual(['Back › Vite']);
    expect(await targets({ query: 'back' })).toHaveLength(2);
    expect(await targets({ limit: 1 })).toHaveLength(1);
    expect(await targets({ query: 'nothing like it' })).toEqual([]);
  });

  it('leaves out what lived in a group this client can no longer see', async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy }]);

    h.clients.update(clientId(h), { groups: ['front'] });

    expect(await history(h)).toEqual([]);
  });

  it('looks past any number of newer removals this client cannot see', async () => {
    const h = await harness();
    const removal = (groupId: string, target: string): AuditDraft => ({
      clientId: clientId(h),
      clientName: 'Claude Code',
      tool: 'delete_command',
      target,
      result: 'ok',
      summary: 'temporal',
      temporary: {
        kind: 'command',
        until: 'devbar_closes',
        backup: 'gone',
        groupId,
      },
    });
    h.audit.record(removal('back', 'Back › Old'));
    for (let i = 0; i < 500; i++) {
      h.advance(1000);
      h.audit.record(removal('front', 'Front › Scratch'));
    }

    h.clients.update(clientId(h), { groups: ['back'] });

    expect(await history(h, { limit: 1 })).toEqual([
      expect.objectContaining({ target: 'Back › Old' }),
    ]);
  });

  it('still checks the group once the backup is gone', async () => {
    const h = await harness();
    await removedAtLaunch(h, [{ slice: deploy }]);
    h.port.backups.clear();

    h.clients.update(clientId(h), { groups: ['front'] });
    expect(await history(h)).toEqual([]);

    h.clients.update(clientId(h), { groups: ['back'] });
    expect(await history(h)).toEqual([
      expect.objectContaining({ target: 'Back › Deploy', definition: null }),
    ]);
  });

  it('shows a workflow, or an entry without its group, with no backup only to a client that sees every group', async () => {
    const h = await harness();
    h.runtime.workflows = [
      {
        id: 'w1',
        name: 'Nightly',
        enabled: true,
        hidden: false,
        trigger: { kind: 'manual', confirm: false },
        graph: { blocks: [], edges: [] },
      },
    ];
    await removedAtLaunch(h, [{ slice: { kind: 'workflow', id: 'w1' } }]);
    // Written before the audit kept the group.
    h.audit.record({
      clientId: clientId(h),
      clientName: 'Claude Code',
      tool: 'delete_command',
      target: 'Back › Old',
      result: 'ok',
      summary: 'temporal',
      temporary: { kind: 'command', until: 'devbar_closes', backup: 'gone' },
    });
    h.port.backups.clear();

    const targets = async () =>
      (await history(h)).map((item) => item.target).sort();
    expect(await targets()).toEqual(['Back › Old', 'Nightly']);

    h.clients.update(clientId(h), { groups: ['back', 'front'] });
    expect(await targets()).toEqual([]);
  });

  it('describes a removed workflow and a removed group whole', async () => {
    const h = await harness();
    h.runtime.workflows = [
      {
        id: 'w1',
        name: 'Nightly',
        enabled: true,
        hidden: false,
        trigger: { kind: 'manual', confirm: false },
        graph: { blocks: [], edges: [] },
      },
    ];
    await removedAtLaunch(h, [
      { slice: { kind: 'workflow', id: 'w1' } },
      { slice: { kind: 'group', groupId: 'front' } },
    ]);

    const items = await history(h);
    expect(items.map((item) => item.definition)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'w1', name: 'Nightly' }),
        expect.objectContaining({ id: 'front', commands: [] }),
      ]),
    );
  });
});
