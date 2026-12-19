import type { McpAnsweredBy } from '../../ipc-contract/mcp-api.js';
import type {
  AnswerBy,
  ConfirmAnswer,
  PendingPrompt,
} from '../prompt-model.js';
import type { AuditLog } from './audit-log.js';
import type { ClientStore } from './client-store.js';
import type { PromptDesk } from './prompt-desk.js';
import { promptLabel } from './prompt-desk.js';

export interface PromptAuditDeps {
  prompts: Pick<PromptDesk, 'onAnswered'>;
  audit: Pick<AuditLog, 'record'>;
  banner(title: string, body: string): void;
}

const ANSWERED_BY: Record<AnswerBy['kind'], McpAnsweredBy> = {
  user: 'user',
  timeout: 'timeout',
  gone: 'gone',
  client: 'client',
};

export function answerWords(
  prompt: PendingPrompt,
  answer: ConfirmAnswer,
): string {
  if (answer.decision !== 'confirm') return 'Cancelar';
  if (prompt.meta.secret) return 'Responder';
  if (answer.value !== undefined) return `«${answer.value}»`;
  return prompt.kind === 'confirm' ? 'Aceptar' : 'Responder';
}

export function watchPromptAnswers(deps: PromptAuditDeps): () => void {
  return deps.prompts.onAnswered((prompt, answer) => {
    const by = 'by' in answer ? answer.by : undefined;
    if (!by) return;
    const words = answerWords(prompt, answer);
    if (by.kind === 'client') {
      deps.banner(
        `DevBar — ${by.clientName} respondió`,
        `${promptLabel(prompt)}: ${words}. Motivo: ${by.reason}`,
      );
      return;
    }
    const escalated = prompt.meta.escalated;
    if (!escalated) return;
    const told =
      prompt.kind === 'text' && answer.decision === 'confirm'
        ? 'Responder'
        : words;
    deps.audit.record({
      clientId: escalated.clientId,
      clientName: escalated.clientName,
      tool: 'escalate_pending',
      target: promptLabel(prompt),
      result: answer.decision === 'confirm' ? 'ok' : 'rejected',
      summary:
        by.kind === 'user'
          ? `Respondido por ti: ${told}`
          : by.kind === 'timeout'
            ? `Nadie respondió; se aplicó: ${told}`
            : 'El que preguntaba ya no está',
      answeredBy: ANSWERED_BY[by.kind],
      reason: escalated.note,
    });
  });
}

export function dropQuestionsOfRevoked(deps: {
  clients: Pick<ClientStore, 'get' | 'onChange'>;
  prompts: Pick<PromptDesk, 'prompts' | 'cancelPrompt'>;
}): () => void {
  return deps.clients.onChange((client) => {
    if (deps.clients.get(client.id)?.status === 'allowed') return;
    for (const prompt of deps.prompts.prompts())
      if (prompt.meta.askerClientId === client.id)
        deps.prompts.cancelPrompt(prompt.id);
  });
}
