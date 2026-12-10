import { describe, expect, it } from 'vitest';
import type { McpClient } from '../src/ipc-contract/mcp-api.js';
import {
  autonomyAllows,
  autonomyCovers,
  autonomyOff,
} from '../src/main/mcp/autonomy-model.js';

function client(
  groups: McpClient['groups'],
  autonomyGroups: McpClient['groups'],
): McpClient {
  return {
    id: 'c',
    name: 'Claude',
    status: 'allowed',
    createdAt: 0,
    lastUsedAt: null,
    callsToday: 0,
    scopes: {} as McpClient['scopes'],
    confirm: {} as McpClient['confirm'],
    groups,
    redactSecrets: true,
    autonomy: { ...autonomyOff(), enabled: true, groups: autonomyGroups },
  };
}

describe('src/main/mcp/autonomy-model.ts — scope', () => {
  it('covers a prompt with no group only when nothing is scoped', () => {
    expect(autonomyCovers(client('all', 'all'), 'process_ask', null)).toBe(
      true,
    );
    expect(autonomyCovers(client('all', ['g1']), 'process_ask', null)).toBe(
      false,
    );
    expect(autonomyCovers(client(['g1'], 'all'), 'process_ask', null)).toBe(
      false,
    );
  });

  it('covers a group only when the client sees it and the mode includes it', () => {
    expect(autonomyCovers(client(['g1'], 'all'), 'element_confirm', 'g1')).toBe(
      true,
    );
    expect(
      autonomyCovers(client(['g1'], ['g2']), 'element_confirm', 'g1'),
    ).toBe(false);
    expect(autonomyCovers(client('all', ['g2']), 'element_confirm', 'g2')).toBe(
      true,
    );
  });

  it('allows an operation regardless of groups, and refuses one left out', () => {
    const scoped = client(['g1'], ['g1']);
    expect(autonomyAllows(scoped, 'mcp_confirm')).toBe(true);
    scoped.autonomy.operations = ['process_ask'];
    expect(autonomyAllows(scoped, 'mcp_confirm')).toBe(false);
    expect(autonomyCovers(scoped, 'element_confirm', 'g1')).toBe(false);
  });
});
