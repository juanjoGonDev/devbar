import type { PrescriptConfirmContext } from '../ipc-contract.js';
import {
  acceptsValue,
  confirmed,
  GONE,
  secsUntil,
  timeoutAnswer,
  withBy,
  CANCEL,
  type AnswerBy,
  type ConfirmAnswer,
  type PendingPrompt,
  type PromptAnswer,
  type PromptAnswerResult,
  type PromptMeta,
} from './prompt-model.js';

export interface Ticket {
  id: string;
  context: PrescriptConfirmContext;
  meta: PromptMeta;
  token: string | null;
  deadline: number | null;
  ownsDeadline: boolean;
  timer: NodeJS.Timeout | null;
  done: boolean;
  settle: (answer: ConfirmAnswer) => void;
}

interface ShownEntry {
  deadline: number | null;
  context: PrescriptConfirmContext;
}

export interface TicketHost {
  now(): number;
  newId(): string;
  setTimer(fn: () => void, ms: number): NodeJS.Timeout;
  clearTimer(timer: NodeJS.Timeout): void;
  shown(token: string): ShownEntry | null;
  settleShown(token: string, answer: ConfirmAnswer): void;
  rearmShown(token: string, ms: number): void;
  contextChanged?(token: string, context: PrescriptConfirmContext): void;
  answered?(prompt: PendingPrompt, answer: ConfirmAnswer): void;
  changed(): void;
}

export interface TicketBook {
  open(
    context: PrescriptConfirmContext,
    meta: PromptMeta,
    deadline: number | null,
  ): { ticket: Ticket; outcome: Promise<ConfirmAnswer> };
  list(): PendingPrompt[];
  get(id: string): PendingPrompt | null;
  answer(id: string, answer: PromptAnswer, by: AnswerBy): PromptAnswerResult;
  escalate(
    id: string,
    by: { clientId: string; clientName: string },
    note: string,
    minSecs: number,
  ): boolean;
  cancel(id: string): boolean;
  dropQueued(match: (ticket: Ticket) => boolean): void;
}

export function createTicketBook(host: TicketHost): TicketBook {
  const tickets = new Map<string, Ticket>();

  const live = (id: string): Ticket | null => {
    const ticket = tickets.get(id);
    return ticket && !ticket.done ? ticket : null;
  };

  const view = (ticket: Ticket): PendingPrompt => {
    const { context } = ticket;
    return {
      id: ticket.id,
      kind: context.kind ?? 'confirm',
      name: context.name,
      title: context.title ?? context.name,
      message: context.message ?? context.detail ?? '',
      command: context.command,
      groupName: context.groupName,
      options: [...(context.options ?? [])],
      defaultValue: context.defaultValue ?? null,
      onTimeout: context.onTimeout,
      deadline: ticket.token
        ? (host.shown(ticket.token)?.deadline ?? null)
        : ticket.deadline,
      shown: ticket.token !== null,
      meta: structuredClone(ticket.meta),
    };
  };

  const finish = (ticket: Ticket, answer: ConfirmAnswer): void => {
    if (ticket.done) return;
    if (ticket.token && host.shown(ticket.token))
      host.settleShown(ticket.token, answer);
    else ticket.settle(answer);
  };

  const arm = (ticket: Ticket): void => {
    if (ticket.timer) host.clearTimer(ticket.timer);
    const deadline = ticket.deadline ?? host.now();
    ticket.timer = host.setTimer(
      () => finish(ticket, timeoutAnswer(ticket.context)),
      Math.max(0, deadline - host.now()),
    );
  };

  const extend = (ticket: Ticket, floor: number): void => {
    const entry = ticket.token ? host.shown(ticket.token) : null;
    if (ticket.ownsDeadline && ticket.deadline !== null) {
      ticket.deadline = Math.max(ticket.deadline, floor);
      arm(ticket);
      if (entry) entry.deadline = ticket.deadline;
    } else if (entry?.deadline != null && ticket.token) {
      entry.deadline = Math.max(entry.deadline, floor);
      ticket.deadline = entry.deadline;
      host.rearmShown(ticket.token, entry.deadline - host.now());
    } else if (!entry && ticket.context.secs !== null) {
      const wanted = secsUntil(floor, host.now());
      ticket.context.secs = Math.max(ticket.context.secs, wanted);
    }
    if (entry?.deadline != null && ticket.token) {
      entry.context.secs = secsUntil(entry.deadline, host.now());
      host.contextChanged?.(ticket.token, { ...entry.context });
    }
  };

  return {
    open(context, meta, deadline) {
      let resolveOuter: (answer: ConfirmAnswer) => void = () => undefined;
      const outcome = new Promise<ConfirmAnswer>((resolve) => {
        resolveOuter = resolve;
      });
      const ticket: Ticket = {
        id: host.newId(),
        context,
        meta,
        token: null,
        deadline,
        ownsDeadline: deadline !== null,
        timer: null,
        done: false,
        settle: (answer) => {
          if (ticket.done) return;
          const snapshot = view(ticket);
          ticket.done = true;
          tickets.delete(ticket.id);
          if (ticket.timer) host.clearTimer(ticket.timer);
          ticket.timer = null;
          resolveOuter(answer);
          host.answered?.(snapshot, answer);
          host.changed();
        },
      };
      tickets.set(ticket.id, ticket);
      if (deadline !== null) arm(ticket);
      host.changed();
      return { ticket, outcome };
    },
    list: () => [...tickets.values()].filter((t) => !t.done).map(view),
    get: (id) => {
      const ticket = live(id);
      return ticket ? view(ticket) : null;
    },
    answer(id, answer, by) {
      const ticket = live(id);
      if (!ticket) return 'already_answered';
      if (
        answer.decision === 'confirm' &&
        !acceptsValue(ticket.context, answer.value)
      )
        return 'invalid_answer';
      finish(ticket, confirmed(answer, by));
      return 'applied';
    },
    escalate(id, by, note, minSecs) {
      const ticket = live(id);
      if (!ticket || ticket.meta.escalated) return false;
      ticket.meta.escalated = { ...by, note };
      ticket.context.escalation = { by: by.clientName, note };
      extend(ticket, host.now() + minSecs * 1000);
      host.changed();
      return true;
    },
    cancel(id) {
      const ticket = live(id);
      if (!ticket) return false;
      finish(ticket, withBy(CANCEL, GONE));
      return true;
    },
    dropQueued(match) {
      for (const ticket of [...tickets.values()])
        if (ticket.token === null && match(ticket)) ticket.settle(CANCEL);
    },
  };
}
