import crypto from 'node:crypto';
import type { PrescriptConfirmContext } from '../ipc-contract.js';
import type { ConfirmDecision } from './ipc-validators.js';
import { launcherLabel, type RunOrigin } from '../run-origin.js';
import {
  acceptsValue,
  askContext,
  CANCEL,
  requester,
  secsUntil,
  timeoutAnswer,
  USER,
  withBy,
  type ConfirmAnswer,
  type PendingPrompt,
  type PromptMeta,
  type PromptSource,
} from './prompt-model.js';
import { createTicketBook, type Ticket } from './prompt-tickets.js';
import type {
  AnswerExtras,
  ConfirmableScript,
  ConfirmOrigin,
  ConfirmQueue,
  ConfirmQueueDeps,
  ConfirmWindowLike,
  YieldingOrigin,
} from './confirm-queue-types.js';

export type {
  ConfirmQueue,
  ConfirmQueueDeps,
  ConfirmWindowLike,
} from './confirm-queue-types.js';

export type { AskInput, ConfirmAnswer } from './prompt-model.js';

const ASKED_SOURCES: ReadonlySet<PromptSource> = new Set([
  'process_ask',
  'terminal_prompt',
  'mcp_ask',
]);
const YIELDED: ConfirmAnswer = { decision: 'cancel', yielded: true };

/**
 * The confirmation gate's whole state machine: the token → pending map, the
 * AUTHORITATIVE auto-resolve timer (ADR-1) and the global serial modal queue
 * (ADR-2). The BrowserWindow is injected, so this is the only place with
 * mutable confirm state and the only place that has to be reasoned about when
 * a cancel races a queued job.
 */

const isYielding = (origin: ConfirmOrigin): origin is YieldingOrigin =>
  origin === 'update' || origin === 'preview';

const yieldsTo = (lower: YieldingOrigin, origin: ConfirmOrigin): boolean =>
  lower === 'preview'
    ? origin !== 'preview'
    : origin === 'pipeline' || origin === 'interactive';

interface PendingConfirm {
  resolve: (answer: ConfirmAnswer) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
  win: ConfirmWindowLike | null;
  context: PrescriptConfirmContext;
  origin: ConfirmOrigin;
  /** When main answers by itself (epoch ms), or null when it never does. */
  deadline: number | null;
  ticket: Ticket | null;
}

export function createConfirmQueue(deps: ConfirmQueueDeps): ConfirmQueue {
  const newToken = deps.newToken ?? (() => crypto.randomUUID());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer));
  const now = deps.now ?? Date.now;

  const pendingConfirms = new Map<string, PendingConfirm>();
  const listeners = new Set<() => void>();
  const promptListeners = new Set<() => void>();
  const answerListeners = new Set<
    (prompt: PendingPrompt, answer: ConfirmAnswer) => void
  >();
  const promptsChanged = (): void => {
    for (const listener of [...promptListeners]) listener();
  };
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
    promptsChanged();
  };
  const book = createTicketBook({
    now,
    newId: deps.newPromptId ?? (() => crypto.randomUUID()),
    setTimer,
    clearTimer,
    shown: (token) => pendingConfirms.get(token) ?? null,
    settleShown: (token, answer) => settle(token, answer),
    rearmShown: (token, ms) => {
      const entry = pendingConfirms.get(token);
      if (entry) armEntry(token, entry, ms);
    },
    ...(deps.contextChanged ? { contextChanged: deps.contextChanged } : {}),
    answered: (prompt, answer) => {
      for (const listener of [...answerListeners]) listener(prompt, answer);
    },
    changed: promptsChanged,
  });
  let confirmChain: Promise<void> = Promise.resolve();
  /**
   * Bumped only by a pipeline cancel, so a PIPELINE job still queued behind
   * `confirmChain` declines instead of showing. An interactive confirmation
   * never consults this counter — the pipeline and an unrelated interactive
   * confirmation happened to share one queue and one counter before, so
   * cancelling the pipeline could silently cancel a manual command's
   * confirmation too.
   */
  let pipelineConfirmGeneration = 0;
  /**
   * Bumped whenever something a waiting prompt yields to arrives (see
   * `yieldsTo`): one still waiting for its turn then steps aside unshown.
   */
  const yieldGeneration: Record<YieldingOrigin, number> = {
    update: 0,
    preview: 0,
  };

  function resolveConfirm(
    token: string,
    decision: ConfirmDecision,
    { at, resume = true, value }: AnswerExtras = {},
  ): void {
    // A «later» with no time to install at is no answer to act on.
    const ticket = pendingConfirms.get(token)?.ticket ?? null;
    if (decision === 'cancel')
      settle(token, ticket ? withBy(CANCEL, USER) : CANCEL);
    else if (decision === 'confirm') {
      if (ticket && !acceptsValue(ticket.context, value)) return;
      settle(token, {
        decision,
        resume,
        ...(value === undefined ? {} : { value }),
        ...(ticket ? { by: USER } : {}),
      });
    } else settle(token, at === undefined ? CANCEL : { decision, at, resume });
  }

  function settle(token: string, answer: ConfirmAnswer): void {
    const entry = pendingConfirms.get(token);
    if (!entry) return; // no-op guard => double-resolve safe
    pendingConfirms.delete(token); // delete FIRST so a re-entrant close is a no-op
    if (entry.timer) clearTimer(entry.timer);
    if (entry.win && !entry.win.isDestroyed()) entry.win.close();
    entry.ticket?.settle(answer);
    entry.resolve(answer);
    changed();
  }

  function armEntry(token: string, entry: PendingConfirm, ms: number): void {
    if (entry.timer) clearTimer(entry.timer);
    entry.timer = setTimer(() => {
      if (pendingConfirms.get(token) === entry)
        settle(token, timeoutAnswer(entry.context));
    }, ms);
  }

  function openModal(
    context: PrescriptConfirmContext,
    origin: ConfirmOrigin,
    ticket: Ticket | null = null,
  ): Promise<ConfirmAnswer> {
    return new Promise<ConfirmAnswer>((resolve, reject) => {
      const token = newToken();
      const owned = ticket?.ownsDeadline === true && ticket.deadline !== null;
      if (owned) context.secs = secsUntil(ticket.deadline ?? now(), now());
      const { secs } = context;
      const relative = secs == null ? null : now() + secs * 1000;
      const entry: PendingConfirm = {
        resolve,
        reject,
        timer: null,
        win: null,
        origin,
        context,
        deadline: owned ? (ticket.deadline ?? null) : relative,
        ticket,
      };
      pendingConfirms.set(token, entry);
      if (ticket) {
        ticket.token = token;
        if (!owned) ticket.deadline = entry.deadline;
      }
      try {
        entry.win = deps.openWindow(token, context);
      } catch (err) {
        pendingConfirms.delete(token); // no window, no timer: nothing ends it
        if (ticket) ticket.token = null;
        throw err;
      }
      changed();
      // AUTHORITATIVE auto-resolve timer lives in MAIN (ADR-1) — the
      // renderer's countdown is purely cosmetic and never resolves on its own.
      if (secs != null && !owned) armEntry(token, entry, secs * 1000);
    });
  }

  function scriptContext(
    script: ConfirmableScript,
    groupName: string | null,
  ): PrescriptConfirmContext {
    return {
      name: script.name,
      command: [script.command, ...(script.args || [])].join(' ').trim(),
      secs: script.confirmSecs,
      onTimeout: script.confirmOnTimeout,
      logo: deps.logo(),
      groupName,
      ...(script.confirmReason ? { confirmReason: script.confirmReason } : {}),
    };
  }

  function prompted(
    context: PrescriptConfirmContext,
    origin: ConfirmOrigin,
    meta: PromptMeta,
    deadline: number | null,
    queued: boolean,
  ): { id: string; outcome: Promise<ConfirmAnswer> } {
    const { ticket, outcome } = book.open(context, meta, deadline);
    const show = (): Promise<ConfirmAnswer> =>
      ticket.done ? outcome : openModal(context, origin, ticket);
    const shown = queued ? enqueue(show, origin, CANCEL) : show();
    void shown.then(ticket.settle, () => ticket.settle(CANCEL));
    return { id: ticket.id, outcome };
  }

  function confirmFor(
    script: ConfirmableScript,
    group: { id: string | null; name: string | null },
    source: PromptSource,
    runOrigin: RunOrigin | undefined,
    queued: boolean,
  ): Promise<boolean> {
    const context = scriptContext(script, group.name);
    const asker = requester(runOrigin ?? null);
    if (asker) context.requestedBy = asker;
    context.launchedBy = launcherLabel(runOrigin ?? null);
    const meta: PromptMeta = {
      source,
      runOrigin: runOrigin ?? null,
      groupId: group.id,
      verified: true,
      escalated: null,
      askedAt: now(),
    };
    const origin = source === 'prescript_confirm' ? 'pipeline' : 'interactive';
    return prompted(context, origin, meta, null, queued).outcome.then(
      (answer) => answer.decision === 'confirm',
    );
  }

  function showConfirmModal(
    script: ConfirmableScript,
    origin: ConfirmOrigin,
    groupName: string | null,
  ): Promise<boolean> {
    return openModal(scriptContext(script, groupName), origin).then(
      (answer) => answer.decision === 'confirm',
    );
  }

  /**
   * Shared enqueue mechanics for EVERY origin: always serializes through the
   * SAME chain so only one modal ever shows at a time (ADR-2). Only a
   * `pipeline` job can be pre-empted while still queued; any other job always
   * shows when its turn comes up.
   */
  /**
   * An install prompt waits with no countdown, possibly with nobody at the
   * desk: it must not hold a script's confirmation (and its countdown) back.
   * It steps aside unanswered, open or still waiting its turn; the update
   * stays ready in About.
   */
  function stepAsideFor(origin: ConfirmOrigin): void {
    for (const lower of ['update', 'preview'] as const) {
      if (!yieldsTo(lower, origin)) continue;
      yieldGeneration[lower] += 1;
      for (const [token, entry] of pendingConfirms)
        if (entry.origin === lower) settle(token, YIELDED);
    }
  }

  function enqueue<T>(
    show: () => Promise<T>,
    origin: ConfirmOrigin,
    declined: T,
  ): Promise<T> {
    stepAsideFor(origin);
    const generation = pipelineConfirmGeneration;
    const yielding = isYielding(origin) ? origin : null;
    const yieldAt = yielding ? yieldGeneration[yielding] : 0;
    const run = (): Promise<T> =>
      (origin === 'pipeline' && generation !== pipelineConfirmGeneration) ||
      (yielding !== null && yieldAt !== yieldGeneration[yielding])
        ? Promise.resolve(declined)
        : show(); // rejects only for an install prompt that never loaded
    const result = confirmChain.then(run, run);
    confirmChain = result.then(
      () => undefined,
      () => undefined,
    ); // neutralize so the next job is unaffected
    return result;
  }

  /** How much «Volver a iniciar…» would bring back, when it is known. */
  function resumeCounts(): Pick<
    PrescriptConfirmContext,
    'resumeCounts' | 'resumeNames'
  > {
    const running = deps.running?.();
    if (!running) return {};
    return {
      resumeCounts: {
        services: running.services.length,
        actions: running.actions.length,
        workflows: running.workflows.length,
      },
      ...(running.labels ? { resumeNames: running.labels } : {}),
    };
  }

  function askToInstall(
    version: string,
    origin: YieldingOrigin,
  ): Promise<ConfirmAnswer> {
    const context: PrescriptConfirmContext = {
      name: `DevBar v${version}`,
      command: '',
      secs: null, // waits for the user, however long it takes
      onTimeout: 'cancel',
      logo: deps.logo(),
      groupName: null,
      title: `DevBar v${version} está lista`,
      detail:
        'Ya está descargada. DevBar se cerrará, se sustituirá por la nueva versión y volverá a abrirse sola.',
      confirmLabel: 'Reiniciar e instalar',
      cancelLabel: 'Ahora no',
      postpone: true,
      ...resumeCounts(),
      clickToConfirm: true,
    };
    // Never over another confirmation (a workflow's opens outside the queue):
    // it steps aside instead, like it does for one that arrives later.
    const show = (): Promise<ConfirmAnswer> =>
      [...pendingConfirms.values()].some((entry) => !isYielding(entry.origin))
        ? Promise.resolve(YIELDED)
        : openModal(context, origin);
    return enqueue(show, origin, YIELDED);
  }

  function windowClosed(token: string, failure?: string): void {
    const entry = pendingConfirms.get(token);
    if (!entry) return;
    const reports = isYielding(entry.origin);
    if (failure === undefined || !reports) {
      resolveConfirm(token, 'cancel');
      return;
    }
    pendingConfirms.delete(token);
    if (entry.timer) clearTimer(entry.timer);
    entry.ticket?.settle(CANCEL);
    entry.reject(new Error(failure));
    changed();
  }

  return {
    showConfirmModal,
    windowClosed,
    resolveConfirm,
    hasPending: (token) => pendingConfirms.has(token),
    getContext: (token) => pendingConfirms.get(token)?.context ?? null,
    // The logo stays out: it is the desktop modal's data URL, kilobytes a
    // phone has no use for.
    pending: () =>
      [...pendingConfirms]
        .filter(
          ([, { origin, context, ticket }]) =>
            origin !== 'update' &&
            origin !== 'preview' &&
            (context.kind ?? 'confirm') === 'confirm' &&
            !ASKED_SOURCES.has(ticket?.meta.source ?? 'element_confirm'),
        )
        .map(([token, { context, deadline }]) => ({
          token,
          name: context.name,
          command: context.command,
          groupName: context.groupName,
          secs: context.secs,
          onTimeout: context.onTimeout,
          deadline,
        })),
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onPromptsChange: (listener) => {
      promptListeners.add(listener);
      return () => promptListeners.delete(listener);
    },
    onAnswered: (listener) => {
      answerListeners.add(listener);
      return () => answerListeners.delete(listener);
    },
    ask: (input) => {
      stepAsideFor('interactive');
      const meta = { ...input.meta, escalated: null, askedAt: now() };
      const deadline = now() + input.secs * 1000;
      const context = askContext(input, deps.logo());
      return prompted(context, 'interactive', meta, deadline, true);
    },
    prompts: () => book.list(),
    prompt: (id) => book.get(id),
    answerPrompt: (id, answer, by) => book.answer(id, answer, by),
    escalatePrompt: (id, by, note, minSecs) =>
      book.escalate(id, by, note, minSecs),
    cancelPrompt: (id) => book.cancel(id),

    /**
     * Cancels every pending PIPELINE confirmation — the pipeline is global, so
     * a cancel is never scoped to one group. Never touches an `interactive`
     * entry: a manual/scheduled confirmation shares the same queue but has
     * nothing to do with a pipeline cancel and must keep waiting unaffected.
     */
    cancelConfirm(): void {
      // Bump FIRST: a pipeline job still queued behind the chain is not in the
      // pending map yet, so without this it would open its modal after the user
      // already cancelled and leave the runner's Promise.all pending.
      pipelineConfirmGeneration += 1;
      book.dropQueued((ticket) => ticket.meta.source === 'prescript_confirm');
      for (const [token, entry] of pendingConfirms) {
        if (entry.origin === 'pipeline') resolveConfirm(token, 'cancel');
      }
    },

    /** Injected into the pre-script runner. */
    confirmScript(script, group, runOrigin) {
      const at = { id: group?.id ?? null, name: group?.name ?? null };
      return confirmFor(script, at, 'prescript_confirm', runOrigin, true);
    },

    confirmInstall: (version) => askToInstall(version, 'update'),
    previewInstall: (version) =>
      askToInstall(version, 'preview').then((a) => a.decision === 'confirm'),
    // At once, outside the serial queue, as before: a workflow prompt with no
    // countdown must not hold a scheduled confirmation (and its timeout)
    // back. A waiting install prompt still steps aside for it.
    confirmInteractive: (script, groupName, runOrigin) => {
      stepAsideFor('interactive');
      const at = { id: null, name: groupName };
      return confirmFor(script, at, 'workflow_confirm', runOrigin, false);
    },

    /**
     * Gate a command/action start behind its optional confirmation modal.
     * Returns true to proceed, false if the user (or the timeout default)
     * declined. For scheduled runs with nobody watching, confirmOnTimeout
     * decides after the countdown.
     */
    confirmIfNeeded(target, group, runOrigin) {
      if (!target || !target.confirm) return Promise.resolve(true);
      // origin 'interactive': a manual/scheduled confirmation must never be
      // cancelled or pre-empted by an unrelated pipeline cancel.
      const script = {
        name: target.name,
        command: target.command,
        args: target.args,
        confirmSecs: target.confirmSecs,
        confirmOnTimeout: target.confirmOnTimeout,
        ...(target.confirmReason
          ? { confirmReason: target.confirmReason }
          : {}),
      };
      const at = { id: group?.id ?? null, name: group?.name ?? null };
      return confirmFor(script, at, 'element_confirm', runOrigin, true);
    },
  };
}
