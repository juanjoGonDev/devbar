import './report-uncaught.js';
import { byId } from './dom.js';
import { installTooltips } from './tooltip.js';
import { initTheme } from './theme.js';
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
function decide(decision: 'confirm' | 'cancel' | 'later'): void {
  if (decided || !token) return;
  decided = true;
  if (countdownInterval) clearInterval(countdownInterval);
  void window.api.resolvePrescriptConfirm(token, decision);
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
  if (context.confirmLabel)
    byId('pc-btn-confirm', HTMLButtonElement).textContent =
      context.confirmLabel;
  if (context.cancelLabel)
    byId('pc-btn-cancel', HTMLButtonElement).textContent = context.cancelLabel;
  // A third answer (installing an update later): shown only when offered.
  const later = byId('pc-btn-later', HTMLButtonElement);
  later.textContent = context.laterLabel ?? '';
  later.hidden = !context.laterLabel;
  if (context.secs != null) {
    const button = byId(
      context.onTimeout === 'confirm' ? 'pc-btn-confirm' : 'pc-btn-cancel',
      HTMLButtonElement,
    );
    const base = button.textContent.trim();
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
byId('pc-btn-later', HTMLButtonElement).addEventListener('click', () => {
  if (asked) decide('later');
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && keyboardConfirms) decide('confirm');
  else if (event.key === 'Escape') decide('cancel');
});
void init();

installTooltips();
