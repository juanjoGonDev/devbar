import type { McpClient } from '../../ipc-contract/mcp-api.js';
import type { ConfirmQueue } from '../confirm-queue.js';
import type { PendingPrompt } from '../prompt-model.js';
import { autonomyActive, autonomyCovers } from './autonomy-model.js';
import type { Redactor } from './redact.js';

export type PromptDesk = Pick<
  ConfirmQueue,
  | 'prompts'
  | 'prompt'
  | 'answerPrompt'
  | 'escalatePrompt'
  | 'cancelPrompt'
  | 'ask'
  | 'onPromptsChange'
  | 'onAnswered'
>;

function startedByOthers(client: McpClient, prompt: PendingPrompt): boolean {
  const origin = prompt.meta.runOrigin;
  if (!origin) return false;
  if (origin.via === 'mcp') return origin.clientId !== client.id;
  return origin.via === 'user';
}

export function canAnswer(
  client: McpClient,
  prompt: PendingPrompt,
  now: number,
): boolean {
  if (!autonomyActive(client, now) || !client.scopes.ask) return false;
  if (prompt.meta.escalated) return false;
  const { source, groupId } = prompt.meta;
  if (source === 'mcp_ask') return false;
  if (source === 'process_ask')
    return autonomyCovers(client, 'process_ask', groupId);
  if (source === 'terminal_prompt')
    return (
      prompt.meta.secret !== true &&
      prompt.meta.needsTerminal !== true &&
      autonomyCovers(client, 'process_ask', groupId)
    );
  if (startedByOthers(client, prompt)) return false;
  if (!prompt.meta.runOrigin) return false;
  const operation =
    source === 'prescript_confirm' ? 'prescript_confirm' : 'element_confirm';
  return autonomyCovers(client, operation, groupId);
}

export function startedByCall(prompt: PendingPrompt, callId: string): boolean {
  const origin = prompt.meta.runOrigin;
  return origin?.via === 'mcp' && origin.callId === callId;
}

const SOURCE_NAMES: Record<PendingPrompt['meta']['source'], string> = {
  element_confirm: 'element_confirmation',
  workflow_confirm: 'workflow_confirmation',
  prescript_confirm: 'prescript_confirmation',
  process_ask: 'process_question',
  terminal_prompt: 'terminal_prompt',
  mcp_ask: 'assistant_question',
};

function startedBy(prompt: PendingPrompt, client: McpClient): string {
  const origin = prompt.meta.runOrigin;
  if (!origin) return 'unknown';
  if (origin.via === 'mcp')
    return origin.clientId === client.id ? 'you' : 'another_assistant';
  return origin.via;
}

export function assistantView(
  prompt: PendingPrompt,
  client: McpClient,
  redact: Pick<Redactor, 'text'>,
): Record<string, unknown> {
  const fallback = prompt.defaultValue ?? undefined;
  return {
    id: prompt.id,
    source: SOURCE_NAMES[prompt.meta.source],
    type: prompt.kind,
    title: redact.text(prompt.title),
    message: redact.text(prompt.message),
    command: prompt.command ? redact.text(prompt.command) : undefined,
    options: prompt.kind === 'choice' ? prompt.options : undefined,
    default:
      fallback !== undefined && prompt.kind === 'text'
        ? redact.text(fallback)
        : fallback,
    on_timeout: prompt.onTimeout === 'confirm' ? 'accept' : 'cancel',
    expires_at:
      prompt.deadline === null ? null : new Date(prompt.deadline).toISOString(),
    origin: {
      group: prompt.groupName,
      item: prompt.name,
      started_by: startedBy(prompt, client),
    },
    verified: prompt.meta.verified,
    risk: prompt.meta.source === 'process_ask' ? 'unknown' : 'executes',
  };
}

export function promptLabel(prompt: PendingPrompt): string {
  return [prompt.groupName, prompt.name].filter(Boolean).join(' › ');
}
