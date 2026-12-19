import './report-uncaught.js';
import { byId } from './dom.js';
import { installTooltips } from './tooltip.js';
import { initTheme } from './theme.js';
import { hydrateIcons } from './icon.js';
import {
  clockLabel,
  postponeAt,
  type PostponeChoice,
} from './postpone-choices.js';
import type { PrescriptConfirmContext } from '../src/ipc-contract.js';
initTheme();
const token = new URLSearchParams(window.location.search).get('token');
let countdownInterval: ReturnType<typeof setInterval> | null = null;
let decided = false;
// The keyboard (Enter, or a key on the focused yes button) says yes only once
// the question is on screen, and never where only a click may (installing an
// update: see `clickToConfirm`).
let keyboardConfirms = false;
// No yes at all, not even a click, before the question is on screen: the
// window may show while its context is still loading. A no is always fine.
let asked = false;
/** An update install: its answer carries «Volver a iniciar…». */
let installsUpdate = false;
let promptKind: 'confirm' | 'choice' | 'text' = 'confirm';
let choiceValue: string | null = null;
let countdownButton: HTMLButtonElement | null = null;
let countdownBase = '';
function decide(decision: 'confirm' | 'cancel'): void;
function decide(decision: 'later', at: number): void;
function decide(decision: 'confirm' | 'cancel' | 'later', at?: number): void {
  if (decided || !token) return;
  decided = true;
  if (countdownInterval) clearInterval(countdownInterval);
  const resume = byId('pc-resume-check', HTMLInputElement).checked;
  if (decision === 'later' && at !== undefined)
    // Main may refuse the time (it went by meanwhile, say): the window then
    // takes a new answer, recomputed from the clock on the next click.
    window.api
      .resolvePrescriptConfirm(token, decision, { at, resume })
      .catch(() => {
        decided = false;
        const error = byId('pc-postpone-error', HTMLElement);
        error.textContent = 'Esa hora ya no vale: elige otra';
        error.hidden = false;
      });
  else if (decision === 'confirm' && installsUpdate)
    void window.api.resolvePrescriptConfirm(token, decision, { resume });
  else if (decision === 'confirm' && promptKind !== 'confirm') {
    const value = promptValue();
    if (value === null) {
      decided = false;
      return;
    }
    void window.api.resolvePrescriptConfirm(token, decision, { value });
  } else void window.api.resolvePrescriptConfirm(token, decision);
}

function promptValue(): string | null {
  if (promptKind === 'text') return byId('pc-text', HTMLInputElement).value;
  return choiceValue;
}

function paintAsker(context: PrescriptConfirmContext): void {
  const asker = byId('pc-asker', HTMLElement);
  asker.replaceChildren();
  if (context.launchedBy) {
    const name = document.createElement('strong');
    name.textContent = context.launchedBy;
    asker.append('Lanzado por ', name);
    asker.hidden = false;
    return;
  }
  const who = context.requestedBy;
  asker.hidden = !who;
  if (!who) return;
  asker.append(`Pregunta: ${who.label}`);
  if (who.detail) asker.append(` · ${who.detail}`);
  if (!who.verified) {
    const flag = document.createElement('span');
    flag.className = 'pc-unverified';
    flag.textContent = ' · no verificado';
    asker.append(flag);
  }
}

function paintEscalation(context: PrescriptConfirmContext): void {
  const note = byId('pc-escalation', HTMLElement);
  const escalation = context.escalation;
  note.hidden = !escalation;
  note.textContent = escalation
    ? `${escalation.by} te lo deja a ti: ${escalation.note}`
    : '';
}

function pickChoice(value: string): void {
  choiceValue = value;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '#pc-options .pc-choice',
  )) {
    const on = button.dataset.value === value;
    button.classList.toggle('is-on', on);
    button.setAttribute('aria-checked', on ? 'true' : 'false');
    button.tabIndex = on ? 0 : -1;
  }
}

function paintPrompt(context: PrescriptConfirmContext): void {
  promptKind = context.kind ?? 'confirm';
  const message = byId('pc-message', HTMLElement);
  message.textContent = context.message ?? '';
  message.hidden = !context.message;
  const options = byId('pc-options', HTMLElement);
  options.replaceChildren();
  options.hidden = promptKind !== 'choice';
  if (promptKind === 'choice') {
    const values = context.options ?? [];
    for (const [index, value] of values.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pc-choice';
      button.setAttribute('role', 'radio');
      button.dataset.value = value;
      button.textContent = value;
      button.addEventListener('click', () => pickChoice(value));
      button.addEventListener('keydown', (event) => {
        const step = ARROW_STEP[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const next = values[(index + step + values.length) % values.length];
        if (next === undefined) return;
        pickChoice(next);
        options
          .querySelector<HTMLButtonElement>(
            `[data-value="${CSS.escape(next)}"]`,
          )
          ?.focus();
      });
      options.append(button);
    }
    const initial = context.defaultValue ?? values[0];
    if (initial !== undefined) pickChoice(initial);
  }
  const text = byId('pc-text', HTMLInputElement);
  text.hidden = promptKind !== 'text';
  text.type = context.secret ? 'password' : 'text';
  text.autocomplete = 'off';
  if (promptKind === 'text') {
    text.value = context.defaultValue ?? '';
    text.placeholder = context.placeholder ?? '';
    text.focus();
  }
}

function startCountdown(context: PrescriptConfirmContext): void {
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = null;
  if (countdownButton) countdownButton.textContent = countdownBase;
  countdownButton = null;
  if (context.secs == null) return;
  const button = byId(
    context.onTimeout === 'confirm' ? 'pc-btn-confirm' : 'pc-btn-cancel',
    HTMLButtonElement,
  );
  const usesDefault =
    context.onTimeout === 'confirm' &&
    (context.kind ?? 'confirm') !== 'confirm' &&
    context.defaultValue !== undefined;
  const base = usesDefault
    ? `Usar valor por defecto: ${context.defaultValue ?? ''}`
    : button.textContent.trim();
  countdownButton = button;
  countdownBase = button.textContent.trim();
  let left = context.secs;
  const paint = (): void => {
    button.textContent = left > 0 ? `${base} (${left}s)` : base;
  };
  paint();
  countdownInterval = setInterval(() => {
    left -= 1;
    if (left <= 0 && countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    paint();
  }, 1000);
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** How many re-run names the hint lists before «y N más». */
const MAX_NAMES = 3;

/**
 * «3 servicios, «Build», «Deploy»»: what «Volver a iniciar…» brings back —
 * the services counted, the actions and workflows by name when known.
 */
function resumeHint(
  counts: { services: number; actions: number; workflows: number },
  names: readonly string[] | undefined,
): string {
  const parts = counts.services
    ? [plural(counts.services, 'servicio', 'servicios')]
    : [];
  if (names) {
    parts.push(...names.slice(0, MAX_NAMES).map((name) => `«${name}»`));
    const rest = names.length - MAX_NAMES;
    const listed = parts.join(', ');
    return rest > 0 ? `${listed} y ${String(rest)} más` : listed;
  }
  if (counts.actions) parts.push(plural(counts.actions, 'acción', 'acciones'));
  if (counts.workflows)
    parts.push(plural(counts.workflows, 'workflow', 'workflows'));
  return parts.join(', ');
}
async function init(): Promise<void> {
  if (!token) {
    window.close();
    return;
  }
  const context = await window.api.getPrescriptConfirmContext(token);
  if (!context) {
    window.close();
    return;
  }
  asked = true;
  keyboardConfirms = context.clickToConfirm !== true;
  const logo = byId('pc-logo', HTMLImageElement);
  if (context.logo) logo.src = context.logo;
  else logo.style.display = 'none';
  // Qualifier line, subordinate to the title below: two groups can each
  // define a script with the same name, so the group tells them apart.
  const groupEl = byId('pc-group', HTMLElement);
  if (context.groupName) groupEl.textContent = context.groupName;
  else groupEl.style.display = 'none';
  byId('pc-title', HTMLElement).textContent =
    context.title ?? `¿Ejecutar «${context.name}»?`;
  const cmd = byId('pc-cmd', HTMLElement);
  cmd.textContent = context.command;
  cmd.hidden = context.command === '';
  // Not a script (installing an update): a line of text instead of a command.
  const detail = byId('pc-detail', HTMLElement);
  detail.textContent = context.detail ?? '';
  detail.hidden = !context.detail;
  byId('pc-reason-text', HTMLElement).textContent = context.confirmReason ?? '';
  byId('pc-reason', HTMLElement).hidden = !context.confirmReason;
  if (context.confirmLabel)
    byId('pc-btn-confirm', HTMLButtonElement).textContent =
      context.confirmLabel;
  if (context.cancelLabel)
    byId('pc-btn-cancel', HTMLButtonElement).textContent = context.cancelLabel;
  // A third answer (installing an update later): shown only when offered.
  byId('pc-btn-later', HTMLButtonElement).hidden = context.postpone !== true;
  // Installing an update: whether the relaunch brings back what runs.
  installsUpdate = context.postpone === true;
  byId('pc-resume', HTMLElement).hidden = !installsUpdate;
  const hint = byId('pc-resume-hint', HTMLElement);
  hint.textContent = context.resumeCounts
    ? resumeHint(context.resumeCounts, context.resumeNames)
    : '';
  hint.title = hint.textContent; // clamped to one line: the whole text here
  paintAsker(context);
  paintEscalation(context);
  paintPrompt(context);
  startCountdown(context);
  window.api.onPrescriptConfirmContext((next) => {
    if (decided) return;
    paintEscalation(next);
    startCountdown(next);
  });
}
byId('pc-btn-confirm', HTMLButtonElement).addEventListener('click', (event) => {
  // Enter or Space on the focused button clicks it with no pointer behind it
  // (detail 0): not a click, where only a click may say yes.
  if (!asked || (event.detail === 0 && !keyboardConfirms)) return;
  decide('confirm');
});
byId('pc-btn-cancel', HTMLButtonElement).addEventListener('click', () =>
  decide('cancel'),
);
// «Posponer…»: the same window switches to a view that picks when.
let postponeChoice: PostponeChoice | null = null;
const otherTime = byId('pc-other-time', HTMLInputElement);
const postponeError = byId('pc-postpone-error', HTMLElement);
const choices = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-postpone]'),
);

function showPostpone(open: boolean): void {
  byId('pc-ask', HTMLElement).hidden = open;
  byId('pc-postpone', HTMLElement).hidden = !open;
  if (!open) {
    // Back where the user left: on «Posponer…».
    byId('pc-btn-later', HTMLButtonElement).focus();
    return;
  }
  const now = new Date();
  for (const button of choices) {
    const time = button.querySelector('[data-postpone-time]');
    const at = postponeAt(button.dataset.postpone as PostponeChoice, now);
    if (time && at) time.textContent = clockLabel(at);
    // Past 22:00, «tonight» is tomorrow's; past midnight, «tomorrow
    // morning» is today's: say so.
    const label = button.querySelector('[data-postpone-label]');
    const today = at?.getDate() === now.getDate();
    if (label && at)
      label.textContent =
        button.dataset.postpone === 'tonight'
          ? today
            ? 'Esta noche'
            : 'Mañana por la noche'
          : today
            ? 'Esta mañana'
            : 'Mañana';
  }
  // Into the group, on its tab stop: the checked choice, or the first.
  (choices.find((b) => b.tabIndex === 0) ?? choices[0])?.focus();
}

/** `fromArrow`: keyboard navigation keeps the focus on the radio itself. */
function pick(choice: PostponeChoice, fromArrow = false): void {
  postponeChoice = choice;
  for (const button of choices) {
    const on = button.dataset.postpone === choice;
    button.classList.toggle('is-on', on);
    button.setAttribute('aria-checked', on ? 'true' : 'false');
    // A radio group is one tab stop: the checked radio.
    button.tabIndex = on ? 0 : -1;
  }
  otherTime.hidden = choice !== 'other';
  if (choice === 'other' && !fromArrow) otherTime.focus();
  postponeError.hidden = true;
}

byId('pc-btn-later', HTMLButtonElement).addEventListener('click', () => {
  if (asked) showPostpone(true);
});
const ARROW_STEP: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};
for (const [index, button] of choices.entries()) {
  button.addEventListener('click', () =>
    pick(button.dataset.postpone as PostponeChoice),
  );
  // Radio keyboard: the arrows move the choice (and the focus), wrapping.
  button.addEventListener('keydown', (event) => {
    const step = ARROW_STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = choices[(index + step + choices.length) % choices.length];
    if (!next) return;
    next.focus();
    pick(next.dataset.postpone as PostponeChoice, true);
  });
}
byId('pc-btn-back', HTMLButtonElement).addEventListener('click', () =>
  showPostpone(false),
);
byId('pc-btn-schedule', HTMLButtonElement).addEventListener('click', () => {
  // Computed now, not when the view opened: «En 1 hora» means from the click.
  const at = postponeChoice
    ? postponeAt(postponeChoice, new Date(), otherTime.value)
    : null;
  if (!at) {
    postponeError.textContent = 'Elige una hora primero';
    postponeError.hidden = false;
    return;
  }
  decide('later', at.getTime());
});
window.addEventListener('keydown', (event) => {
  // In the «Posponer…» view, Escape goes back instead of answering.
  const postponing = !byId('pc-postpone', HTMLElement).hidden;
  if (event.key === 'Escape' && postponing) showPostpone(false);
  else if (event.key === 'Enter' && keyboardConfirms && !postponing)
    decide('confirm');
  else if (event.key === 'Escape') decide('cancel');
});
hydrateIcons(document.body);
void init();

installTooltips();
