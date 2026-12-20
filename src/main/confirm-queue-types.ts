import type { Action, Command, Group, PreScript } from '../domain-types.js';
import type { PrescriptConfirmContext } from '../ipc-contract.js';
import type { RemoteConfirmView } from '../ipc-contract/remote-wire.js';
import type { ConfirmDecision } from './ipc-validators.js';
import type { RunningSet } from '../session-resume.js';
import type { RunOrigin } from '../run-origin.js';
import type {
  AnswerBy,
  AskInput,
  ConfirmAnswer,
  PendingPrompt,
  PromptAnswer,
  PromptAnswerResult,
} from './prompt-model.js';

export interface AnswerExtras {
  at?: number;
  resume?: boolean;
  value?: string;
}

/** The minimum a confirm modal window has to offer. */
export interface ConfirmWindowLike {
  isDestroyed: () => boolean;
  close: () => void;
}

/**
 * `pipeline` = the global pre-script pipeline, cancellable in bulk via
 * `cancelConfirm`. `interactive` = a manual/scheduled command or action
 * confirmation (`confirmIfNeeded`). Both origins share the SAME serial modal
 * queue (ADR-2) and the SAME pending map — origin only decides which entries
 * `cancelConfirm` may resolve, and which queued jobs the generation counter
 * may pre-empt. `update` = restarting to install a downloaded update: never
 * cancelled by a pipeline cancel, and kept off a phone (which installs
 * through its own button). `preview` = the dev panel's look at that modal.
 * Prompts that wait with no countdown step aside, unanswered, for the ones
 * that matter more: a preview for anything, an install for any script.
 */
export type ConfirmOrigin = 'pipeline' | 'interactive' | 'update' | 'preview';
export type YieldingOrigin = 'update' | 'preview';

/** The fields a confirmable target contributes to the modal. */
export type ConfirmableScript = Pick<
  PreScript,
  | 'name'
  | 'command'
  | 'args'
  | 'confirmSecs'
  | 'confirmOnTimeout'
  | 'confirmReason'
> & { title?: string; confirmLabel?: string };

export interface ConfirmQueueDeps {
  /** Opens the modal for `token`; called AFTER the entry is registered so the
   *  renderer's `getContext` round-trip can already find it. */
  openWindow: (
    token: string,
    context: PrescriptConfirmContext,
  ) => ConfirmWindowLike;
  /** Data-URL logo for the modal; '' degrades gracefully (hides the <img>). */
  logo: () => string;
  newToken?: () => string;
  setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearTimer?: (timer: NodeJS.Timeout) => void;
  now?: () => number;
  /** What runs now: the install modal says how much comes back. */
  running?: () => RunningSet;
  newPromptId?: () => string;
  contextChanged?: (token: string, context: PrescriptConfirmContext) => void;
}

export interface ConfirmQueue {
  /** Opens at once, bypassing the queue: for this module's own tests only.
   *  Every real caller goes through a queued entrypoint. */
  showConfirmModal: (
    script: ConfirmableScript,
    origin: ConfirmOrigin,
    groupName: string | null,
  ) => Promise<boolean>;
  confirmScript: (
    script: ConfirmableScript,
    group: Group | null,
    origin?: RunOrigin,
  ) => Promise<boolean>;
  confirmIfNeeded: (
    target: Command | Action | null | undefined,
    group: Group | null,
    origin?: RunOrigin,
    stopLine?: string,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  confirmNode: (
    target: Command | Action | null | undefined,
    group: Group | null,
    origin?: RunOrigin,
  ) => Promise<boolean>;
  /**
   * «Reiniciar e instalar» for a downloaded update; waits for an answer.
   * `later` is the third one: «Posponer…» to the time chosen there.
   */
  confirmInstall: (version: string) => Promise<ConfirmAnswer>;
  /** The same modal for the dev panel, which anything real pushes aside. */
  previewInstall: (version: string) => Promise<boolean>;
  /** A script's confirmation outside any pipeline (a workflow run, the dev
   *  panel): opens at once, never cancelled by a pipeline cancel, and makes
   *  a waiting install prompt step aside. */
  confirmInteractive: (
    script: ConfirmableScript,
    groupName: string | null,
    origin?: RunOrigin,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  ask: (input: AskInput) => { id: string; outcome: Promise<ConfirmAnswer> };
  prompts: () => PendingPrompt[];
  prompt: (id: string) => PendingPrompt | null;
  answerPrompt: (
    id: string,
    answer: PromptAnswer,
    by: AnswerBy,
  ) => PromptAnswerResult;
  escalatePrompt: (
    id: string,
    by: { clientId: string; clientName: string },
    note: string,
    minSecs: number,
  ) => boolean;
  cancelPrompt: (id: string) => boolean;
  onPromptsChange: (listener: () => void) => () => void;
  onAnswered: (
    listener: (prompt: PendingPrompt, answer: ConfirmAnswer) => void,
  ) => () => void;
  cancelConfirm: () => void;
  /** `at` goes with `later` (the time a postponed install was set to);
   *  `resume`, with an install's answer (default: bring everything back). */
  resolveConfirm: (
    token: string,
    decision: ConfirmDecision,
    extras?: AnswerExtras,
  ) => void;
  hasPending: (token: string) => boolean;
  /**
   * The modal's window went away. Closed, it is a cancel. Never loaded
   * (`failure`), an install prompt or its preview REJECTS with the reason, so
   * it is reported instead of passing for «Ahora no»; a script still cancels.
   */
  windowClosed: (token: string, failure?: string) => void;
  getContext: (token: string) => PrescriptConfirmContext | null;
  /** Every open confirmation, for surfaces other than its modal (a phone). */
  pending: () => RemoteConfirmView[];
  /** Called after a confirmation opens or closes; returns the unsubscribe. */
  onChange: (listener: () => void) => () => void;
}
