import { wireModal } from './modal.js';
import { hydrateIcons, icon } from './icon.js';
import {
  GH_BODY_EMPTY,
  GH_BODY_MAX,
  GH_BODY_TOO_LONG,
  GH_TITLE_MAX,
  ghBodyError,
  ghTitleError,
} from '../src/gh-body.js';
import type { ReportOrigin } from '../src/ipc-contract.js';
import { paintIssuePreview } from './report-preview.js';

/**
 * The «Reportar fallo» dialog. It opens on a preview of the issue as GitHub
 * will show it, the template's sections filled in; «Editar» changes its
 * title and Markdown. With the gh CLI installed and logged in, «Publicar en
 * GitHub» creates the issue with the user's account; without it, «Abrir en
 * GitHub» opens the form pre-filled (as much as the URL allows) with the
 * whole text on the clipboard. Main redacts the text again either way.
 *
 * The dialog STAYS OPEN after an action: the status line is the feedback.
 * Volver and × dismiss it; so do a click outside and Escape, unless the
 * user edited the text.
 */

let dialog: HTMLDialogElement | null = null;
/** The report a notice opened (its id, main keeps the text), or none. */
let subject: string | undefined;

const GITHUB_LABEL = 'Abrir en GitHub';
const GH_LABEL = 'Publicar en GitHub';
const GH_CHECKING = 'Comprobando gh…';
const SENDING = 'Enviando el informe a GitHub…';
const DISCARD =
  'Tienes cambios sin guardar en este reporte. ¿Abrir el otro y descartarlos?';

/** Whether the open dialog announced gh: only then does the click use it. */
let viaGh = false;
/** gh already created this report's issue (even if its page never opened). */
let issueCreated = false;
/** The report text this open loaded. */
let previewBody: string | null = null;
let previewTitle = '';
/** Each report gh created, or may have (by subject, a plain one undefined):
 *  what the dialog said, and the text the click's open had loaded. A reopen
 *  says it again and stays locked, even after another report opened. Only a
 *  plain report with other text is a new one, and not when gh could not
 *  tell (MAYBE): its own warning in app.log changes the text, no proof. */
const created = new Map<string | undefined, [Outcome, string | null]>();
/** A GitHub report is on its way: it outlives a close of the dialog, and no
 *  second one may start (gh would publish a duplicate issue). */
let publishing = false;

type Tab = 'preview' | 'edit';

function build(): HTMLDialogElement {
  const next = document.createElement('dialog');
  next.className = 'modal modal-report';
  next.innerHTML = `
    <header class="modal-header">
      <h2>Reportar fallo</h2>
      <span class="spacer"></span>
      <button type="button" class="modal-close" data-close aria-label="Cerrar"><span class="icon" data-icon="x"></span></button>
    </header>
    <div class="modal-body">
      <p class="report-origin" data-origin role="note" hidden></p>
      <div class="detail-tabs report-tabs" role="tablist" aria-label="Reporte">
        <button type="button" class="detail-tab" role="tab" id="report-tab-preview" aria-controls="report-panel-preview" data-tab="preview">Vista previa</button>
        <button type="button" class="detail-tab" role="tab" id="report-tab-edit" aria-controls="report-panel-edit" data-tab="edit">Editar</button>
      </div>
      <div class="detail-panel" role="tabpanel" id="report-panel-preview" aria-labelledby="report-tab-preview" data-panel="preview">
        <article class="issue-preview">
          <header class="issue-preview-head">
            <h3 class="issue-preview-title" data-issue-title></h3>
            <p class="issue-preview-meta"><span class="issue-state">Abierto</span><span class="issue-label">bug</span><span data-issue-where></span></p>
          </header>
          <div class="issue-preview-body" data-issue-body></div>
        </article>
      </div>
      <div class="detail-panel report-edit" role="tabpanel" id="report-panel-edit" aria-labelledby="report-tab-edit" data-panel="edit" hidden>
        <label class="report-field">Título
          <input type="text" data-gh-title maxlength="${String(GH_TITLE_MAX)}" spellcheck="false">
        </label>
        <label class="report-field">Texto, en Markdown como en GitHub
          <textarea data-gh-body rows="14" maxlength="${String(GH_BODY_MAX)}" spellcheck="false"></textarea>
        </label>
      </div>
      <p class="muted small" data-summary></p>
      <p class="muted small">Sin credenciales ni rutas personales: se quitan al prepararlo y otra vez al publicar. Revisa que no quede ningún otro dato privado.</p>
      <p class="muted small" data-status role="status"></p>
    </div>
    <div class="modal-actions">
      <button type="button" class="small-btn with-icon" data-copy><span class="icon" data-icon="copy"></span> Copiar markdown</button>
      <button type="button" class="small-btn" data-back>Volver</button>
      <button type="button" class="small-btn primary" data-github>${GITHUB_LABEL}</button>
    </div>`;
  hydrateIcons(next);
  document.body.appendChild(next);
  // A stray click outside, or Escape, must not throw away edited text.
  wireModal(next, { keepOpen: () => edited(next) });
  next.addEventListener('cancel', (event) => {
    if (edited(next)) event.preventDefault();
  });
  for (const tab of next.querySelectorAll<HTMLButtonElement>('[data-tab]'))
    tab.addEventListener('click', () => selectTab(next, tabOf(tab)));
  next
    .querySelector('[role="tablist"]')
    ?.addEventListener('keydown', (event) => {
      const key = (event as KeyboardEvent).key;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      const tab: Tab =
        key === 'Home' || (key !== 'End' && selectedTab(next) === 'edit')
          ? 'preview'
          : 'edit';
      selectTab(next, tab);
      next.querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.focus();
    });
  // A link in the preview leads nowhere: it is only how GitHub will show it.
  next
    .querySelector('[data-issue-body]')
    ?.addEventListener('click', (event) => {
      if ((event.target as Element).closest('a')) event.preventDefault();
    });
  return next;
}

const tabOf = (button: HTMLElement): Tab =>
  button.dataset.tab === 'edit' ? 'edit' : 'preview';

function selectedTab(dlg: HTMLDialogElement): Tab {
  const on = dlg.querySelector<HTMLElement>('[data-tab][aria-selected="true"]');
  return on ? tabOf(on) : 'preview';
}

const field = <T extends HTMLElement>(dlg: HTMLDialogElement, name: string) =>
  dlg.querySelector<T>(`[data-gh-${name}]`);
const titleOf = (dlg: HTMLDialogElement): string =>
  field<HTMLInputElement>(dlg, 'title')?.value ?? '';
const bodyOf = (dlg: HTMLDialogElement): string =>
  field<HTMLTextAreaElement>(dlg, 'body')?.value ?? '';

/** The user changed what this open loaded: the dialog keeps it open. */
function edited(dlg: HTMLDialogElement): boolean {
  return (
    previewBody !== null &&
    (bodyOf(dlg) !== previewBody || titleOf(dlg) !== previewTitle)
  );
}

function paint(dlg: HTMLDialogElement): void {
  paintIssuePreview(dlg, titleOf(dlg), bodyOf(dlg), viaGh);
}

/** Preview or edit; the preview is painted from what the editor holds. */
function selectTab(dlg: HTMLDialogElement, tab: Tab): void {
  for (const button of dlg.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    const on = tabOf(button) === tab;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  for (const panel of dlg.querySelectorAll<HTMLElement>('[data-panel]'))
    panel.hidden = panel.dataset.panel !== tab;
  if (tab === 'preview') paint(dlg);
}

/** A leading check icon marks the outcomes that did what was asked. */
interface Outcome {
  ok: boolean;
  message: string;
}

function setStatus(dlg: HTMLDialogElement, outcome: Outcome | null): void {
  const status = dlg.querySelector<HTMLElement>('[data-status]');
  if (!status) return;
  status.replaceChildren();
  if (!outcome) return;
  if (outcome.ok) status.append(icon('check'), ' ');
  status.append(outcome.message);
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** «Se incluirán 3 errores y 5 avisos recientes»: what the report lists. */
function summaryText(errors: number, warnings: number): string {
  if (errors === 0 && warnings === 0)
    return 'No hay errores ni avisos recientes';
  return `Se incluirán ${plural(errors, 'error', 'errores')} y ${plural(warnings, 'aviso', 'avisos')} recientes`;
}

/** Who detected what the report is about: said before anything else. */
function originText(origin: ReportOrigin): string {
  return origin.kind === 'error'
    ? 'DevBar ha detectado un error y te propone reportarlo. Si sabes qué estabas haciendo, añádelo antes de publicar.'
    : `«${origin.client}» ha detectado un problema y te propone reportarlo. Su descripción la ha escrito una IA y no está verificada: revísala antes de publicar.`;
}

/** Each open asks again; only the newest answer may paint the dialog. */
let previewGeneration = 0;
/** This open's preview answered: until then there is nothing to send. */
let previewAnswered = false;
/** This open learnt whether gh will be used. */
let ghAnswered = false;

/**
 * The GitHub button waits for both answers (its label must not change under
 * a pointer, and it sends this open's text), and stays locked while a
 * report is on its way or once its issue exists.
 */
function lockGithub(dlg: HTMLDialogElement): void {
  const button = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (button)
    button.disabled =
      publishing || issueCreated || !ghAnswered || !previewAnswered;
}

async function loadPreview(dlg: HTMLDialogElement): Promise<void> {
  const generation = ++previewGeneration;
  previewBody = null;
  previewTitle = '';
  // This open's report: the editor starts there, and keeps the user's
  // edits until the dialog is opened again.
  const body = field<HTMLTextAreaElement>(dlg, 'body');
  const title = field<HTMLInputElement>(dlg, 'title');
  if (body) body.value = '';
  if (title) title.value = '';
  const origin = dlg.querySelector<HTMLElement>('[data-origin]');
  if (origin) origin.hidden = true;
  previewAnswered = false;
  const summary = dlg.querySelector<HTMLElement>('[data-summary]');
  if (summary) summary.textContent = '';
  paint(dlg);
  try {
    const res = await window.api.reportPreview(subject);
    if (generation !== previewGeneration || !res.ok) return;
    if (origin && res.origin) {
      origin.textContent = originText(res.origin);
      origin.hidden = false;
    }
    previewTitle = res.title ?? '';
    if (title) title.value = previewTitle;
    if (summary)
      summary.textContent = summaryText(res.errors ?? 0, res.warnings ?? 0);
    previewBody = res.ghBody ?? res.text ?? '';
    if (body) body.value = previewBody;
    paint(dlg);
    // Not a report gh created (another's answer came while this one showed),
    // or a plain one with other text: a new report, gh may publish it.
    const known = created.get(subject);
    const renewed =
      !known ||
      (subject === undefined && known[0] !== MAYBE && previewBody !== known[1]);
    if (issueCreated && !publishing && renewed) {
      issueCreated = false;
      created.delete(subject);
      setStatus(dlg, null);
    }
  } catch {
    // No preview is not a failure: the actions below still work.
  } finally {
    if (generation === previewGeneration) {
      previewAnswered = true;
      lockGithub(dlg);
    }
  }
}

/** Each open asks again; only the newest answer may switch the button. */
let ghGeneration = 0;

function showGitHubPath(dlg: HTMLDialogElement, gh: boolean): void {
  viaGh = gh;
  const button = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (button) button.textContent = gh ? GH_LABEL : GITHUB_LABEL;
  paint(dlg);
}

async function loadGhAvailability(dlg: HTMLDialogElement): Promise<void> {
  const generation = ++ghGeneration;
  showGitHubPath(dlg, false);
  ghAnswered = false;
  // Says why the GitHub button waits, unless a report in flight says more.
  const status = dlg.querySelector<HTMLElement>('[data-status]');
  if (!publishing && !issueCreated)
    setStatus(dlg, { ok: false, message: GH_CHECKING });
  try {
    const gh = await window.api.reportGhAvailable();
    if (generation === ghGeneration) showGitHubPath(dlg, gh);
  } catch {
    // No answer: the browser flow, which never publishes on its own.
  } finally {
    if (generation === ghGeneration) {
      ghAnswered = true;
      lockGithub(dlg);
      if (status?.textContent === GH_CHECKING) setStatus(dlg, null);
    }
  }
}

interface ReportResult {
  ok: boolean;
  error?: string;
  bodyIncluded?: boolean;
  copied?: boolean;
  createdWithGh?: boolean;
  ghFailed?: boolean;
  ghUncertain?: boolean;
  url?: string;
}

/** gh could not tell whether it created the issue. */
const MAYBE: Outcome = {
  ok: false,
  message:
    'Puede que el issue se haya creado; revisa los issues de DevBar en GitHub antes de enviarlo otra vez',
};

/**
 * GitHub-path feedback. The text is ALWAYS on the clipboard, so every
 * outcome says so: the pre-filled form can still arrive short (the URL
 * budget trims it) or not arrive at all (GitHub answers an error page, the
 * browser never opens), and a user who was never told about the clipboard
 * has no way back from any of that.
 */
function githubOutcomeMessage(res: ReportResult): Outcome {
  if (res.ghUncertain) return MAYBE;
  const copiedText = 'el texto está en el portapapeles';
  if (res.createdWithGh)
    return {
      ok: true,
      message: res.ok
        ? `Issue creado en GitHub con gh — ${copiedText}`
        : `Issue creado en GitHub con gh: ${res.url ?? ''} — el navegador no se abrió`,
    };
  const ghFailed = res.ghFailed ? 'gh no pudo crear el issue. ' : '';
  if (res.ok)
    return {
      ok: true,
      message: `${ghFailed}${
        res.bodyIncluded
          ? `Formulario preparado en GitHub — ${copiedText}`
          : 'Copiado al portapapeles — pégalo en GitHub'
      }`,
    };
  return res.copied
    ? {
        ok: true,
        message:
          'Copiado al portapapeles — el navegador no se abrió; pégalo en GitHub',
      }
    : {
        ok: false,
        // Main judged the text with the same rule as the dialog.
        message:
          res.error === GH_BODY_EMPTY || res.error === GH_BODY_TOO_LONG
            ? res.error
            : 'No se pudo preparar',
      };
}

async function runAction(
  dlg: HTMLDialogElement,
  action: () => Promise<ReportResult>,
  success: (res: ReportResult) => Outcome,
  failure: string,
): Promise<void> {
  // «Volver» stays: closing never stops what is already on its way.
  const buttons = dlg.querySelectorAll<HTMLButtonElement>(
    '.modal-actions button:not([data-back])',
  );
  buttons.forEach((b) => (b.disabled = true));
  const [about, from] = [subject, previewBody]; // the report this click sends
  try {
    const res = await action();
    // Created, or maybe created: either way gh does not send it again —
    // even when the dialog was closed and reopened meanwhile, which then
    // shows the outcome.
    const outcome = success(res);
    if (res.createdWithGh || res.ghUncertain) {
      issueCreated = true;
      created.set(about, [outcome, from]);
    }
    setStatus(dlg, outcome);
  } catch {
    setStatus(dlg, { ok: false, message: failure });
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    // The issue exists, or another is still being sent: no second one.
    lockGithub(dlg);
  }
}

/**
 * Why the text cannot be sent, said in the editor with the focus on the
 * field at fault; null when it can. The title first, unless it does not go
 * (a copy): it is what GitHub lists the issue by, and a notice's title may
 * come from an assistant.
 */
function refuse(dlg: HTMLDialogElement, title = true): string | null {
  const badTitle = title ? ghTitleError(titleOf(dlg)) : null;
  const invalid = badTitle ?? ghBodyError(bodyOf(dlg));
  if (!invalid) return null;
  setStatus(dlg, { ok: false, message: invalid });
  selectTab(dlg, 'edit');
  field(dlg, badTitle ? 'title' : 'body')?.focus();
  return invalid;
}

/** `about`: the id of the report a notice opened; none for a plain one. */
export function openReportModal(about?: string): void {
  // Edited text stays for the same report, and for another one on a no.
  if (dialog?.isConnected && dialog.open && edited(dialog))
    if (about === subject || !confirm(DISCARD)) return;
  subject = about;
  // gh created this one, or may have: locked, and says so again.
  const known = created.get(subject);
  issueCreated = known !== undefined;
  /** This open's report, for every request it makes. */
  const aboutIt = subject === undefined ? {} : { subject };
  // A fresh jsdom document (tests, or a re-created window) invalidates the
  // cached element: rebuild rather than resurrect a node from a dead tree.
  if (dialog && !dialog.isConnected) dialog = null;
  const dlg = dialog ?? build();
  dialog = dlg;
  // A report still being sent keeps the GitHub button locked (and says so);
  // so does one whose issue exists, or may: until a new report starts.
  setStatus(
    dlg,
    publishing ? { ok: false, message: SENDING } : (known?.[0] ?? null),
  );
  selectTab(dlg, 'preview');
  void loadPreview(dlg);
  void loadGhAvailability(dlg);
  lockGithub(dlg);
  if (!dlg.open) dlg.showModal();
  const back = dlg.querySelector<HTMLButtonElement>('[data-back]');
  if (back) back.onclick = () => dlg.close();
  const github = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (github)
    github.onclick = () => {
      if (github.disabled || issueCreated || publishing) return;
      // Without a preview there is no text of this open: main's own report
      // goes instead, to the form (gh never publishes what nobody saw).
      if (previewBody === null && !viaGh) {
        void runAction(
          dlg,
          () => window.api.reportIssue({ viaGh: false, ...aboutIt }),
          githubOutcomeMessage,
          'No se pudo preparar',
        );
        return;
      }
      if (refuse(dlg)) return;
      const text = { body: bodyOf(dlg), title: titleOf(dlg), ...aboutIt };
      if (!viaGh) {
        void runAction(
          dlg,
          () => window.api.reportIssue({ viaGh: false, ...text }),
          githubOutcomeMessage,
          'No se pudo preparar',
        );
        return;
      }
      publishing = true;
      setStatus(dlg, { ok: false, message: SENDING });
      // The GitHub button is locked meanwhile: «Volver» stays usable.
      dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
      void runAction(
        dlg,
        () =>
          window.api.reportIssue({ viaGh: true, ...text }).finally(() => {
            publishing = false;
          }),
        githubOutcomeMessage,
        'No se pudo preparar',
      );
    };
  const copy = dlg.querySelector<HTMLButtonElement>('[data-copy]');
  if (copy)
    copy.onclick = () => {
      // What the editor holds, once there is something (GitHub must take
      // it; no title goes); else main's report.
      const body = previewBody === null ? undefined : bodyOf(dlg);
      if (body !== undefined && refuse(dlg, false)) return;
      void runAction(
        dlg,
        () =>
          body === undefined
            ? window.api.copyReport(subject)
            : window.api.copyReport(subject, body),
        (res) =>
          res.ok
            ? { ok: true, message: 'Markdown copiado al portapapeles' }
            : { ok: false, message: 'No se pudo copiar' },
        'No se pudo copiar el informe',
      );
    };
}
