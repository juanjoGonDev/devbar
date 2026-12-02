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

/**
 * The «Reportar fallo» dialog: explains what is about to happen (the
 * report template is copied to the clipboard, then GitHub opens with the
 * form pre-filled when the URL budget allows it) and offers a copy-only
 * path for whoever prefers to paste the report themselves. With the gh CLI
 * installed and logged in, the GitHub button first shows the text gh will
 * publish, editable; only «Publicar en GitHub» creates the issue.
 *
 * The dialog STAYS OPEN after either action: the status line under the
 * buttons is the feedback, and the user may want to copy again or go
 * back. Only Volver, the × button or a backdrop click dismiss it.
 */

let dialog: HTMLDialogElement | null = null;
/** The report a notice opened (its id, main keeps the text), or none. */
let subject: string | undefined;

const GITHUB_LABEL = 'Reportar bug en GitHub';
const GH_LABEL = 'Crear issue con gh';
const GH_CHECKING = 'Comprobando gh…';
const SENDING = 'Enviando el informe a GitHub…';

/** Whether the open dialog announced gh: only then does the click use it. */
let viaGh = false;
/** gh already created this report's issue (even if its page never opened). */
let issueCreated = false;
/** What the dialog said about that issue: a reopen says it again. */
let createdOutcome: Outcome | null = null;
/** The report text this open previewed, and the one that issue came from:
 *  only a reopen with a different report may start a new issue. */
let previewBody: string | null = null;
let createdFrom: string | null = null;
/** gh could not tell whether it created the issue: no other may start this
 *  session — a changed preview (gh's own warning in app.log) is no proof. */
let createdMaybe = false;
/** A GitHub report is on its way: it outlives a close of the dialog, and no
 *  second one may start (gh would publish a duplicate issue). */
let publishing = false;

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
      <p>
        Al continuar se copia al portapapeles la plantilla del informe
        (versión, sistema, errores y avisos recientes y últimas líneas de
        <code>app.log</code>), ya limpia de credenciales, y se abre GitHub
        con el formulario pre-relleno cuando la URL no es demasiado larga.
      </p>
      <p class="small" data-gh-note hidden>
        Tienes la CLI <code>gh</code> con la sesión iniciada: el issue se
        creará en GitHub con tu cuenta. Antes podrás revisar (y editar) el
        texto que se publicará.
      </p>
      <p class="small" data-summary></p>
      <details data-preview hidden>
        <summary class="small">Ver el informe</summary>
        <pre class="small report-preview"></pre>
      </details>
      <div class="report-gh-review" data-gh-review hidden>
        <p class="small">
          Esto es lo que se publicará en GitHub con tu cuenta de
          <code>gh</code>; puedes editarlo. Antes de publicar se vuelven a
          quitar credenciales y rutas personales: revisa que no quede ningún
          otro dato privado.
        </p>
        <input type="text" class="report-title" data-gh-title maxlength="${String(GH_TITLE_MAX)}" spellcheck="false" aria-label="Título del issue">
        <textarea class="report-preview" data-gh-body rows="12" maxlength="${String(GH_BODY_MAX)}" spellcheck="false" aria-label="Texto del issue"></textarea>
        <div class="report-gh-actions">
          <button type="button" class="small-btn" data-gh-cancel>Cancelar</button>
          <button type="button" class="small-btn primary" data-gh-publish>Publicar en GitHub</button>
        </div>
      </div>
      <p class="muted small" data-status role="status"></p>
    </div>
    <div class="modal-actions">
      <button type="button" class="small-btn with-icon" data-copy><span class="icon" data-icon="copy"></span> Copiar reporte</button>
      <button type="button" class="small-btn" data-back>Volver</button>
      <button type="button" class="small-btn primary" data-github>${GITHUB_LABEL}</button>
    </div>`;
  hydrateIcons(next);
  document.body.appendChild(next);
  // A stray click outside must not throw away the text under review.
  wireModal(next, {
    keepOpen: () =>
      next.querySelector<HTMLElement>('[data-gh-review]')?.hidden === false,
  });
  // Escape over the review closes the review alone, like «Cancelar».
  next.addEventListener('cancel', (event) => {
    if (next.querySelector<HTMLElement>('[data-gh-review]')?.hidden !== false)
      return;
    event.preventDefault();
    showReview(next, false);
    focusGithub(next);
  });
  return next;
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
/** This open's preview answered: until then the review has nothing to show. */
let previewAnswered = false;
/** This open learnt whether gh will be used. */
let ghAnswered = false;

/**
 * The GitHub button waits for both answers (its label must not change under
 * a pointer, and gh's review needs this open's text), and stays locked while
 * a report is on its way or once its issue exists.
 */
function lockGithub(dlg: HTMLDialogElement): void {
  const button = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (button)
    button.disabled =
      publishing || issueCreated || !ghAnswered || (viaGh && !previewAnswered);
}

async function loadPreview(dlg: HTMLDialogElement): Promise<void> {
  const generation = ++previewGeneration;
  previewBody = null;
  // What gh would publish, from THIS open's preview: the review starts
  // there, and keeps the user's edits until the dialog is opened again.
  const ghBody = dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]');
  if (ghBody) ghBody.value = '';
  const ghTitle = dlg.querySelector<HTMLInputElement>('[data-gh-title]');
  if (ghTitle) ghTitle.value = '';
  const origin = dlg.querySelector<HTMLElement>('[data-origin]');
  if (origin) origin.hidden = true;
  previewAnswered = false;
  const summary = dlg.querySelector<HTMLElement>('[data-summary]');
  const details = dlg.querySelector<HTMLElement>('[data-preview]');
  const pre = details?.querySelector('pre');
  if (summary) summary.textContent = '';
  if (details) details.hidden = true;
  try {
    const res = await window.api.reportPreview(subject);
    if (generation !== previewGeneration || !res.ok) return;
    if (origin && res.origin) {
      origin.textContent = originText(res.origin);
      origin.hidden = false;
    }
    if (ghTitle) ghTitle.value = res.title ?? '';
    if (summary)
      summary.textContent = summaryText(res.errors ?? 0, res.warnings ?? 0);
    if (pre) pre.textContent = res.text ?? '';
    if (details) details.hidden = false;
    previewBody = res.ghBody ?? res.text ?? '';
    if (ghBody) ghBody.value = previewBody;
    if (
      issueCreated &&
      !createdMaybe &&
      !publishing &&
      previewBody !== createdFrom
    ) {
      issueCreated = false; // a new report: gh may publish it
      createdOutcome = null;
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
  const note = dlg.querySelector<HTMLElement>('[data-gh-note]');
  if (note) note.hidden = !gh;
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

/**
 * GitHub-path feedback. The report is ALWAYS on the clipboard, so every
 * outcome says so: the pre-filled form can still arrive short (the URL
 * budget trims the log excerpt) or not arrive at all (GitHub answers an
 * error page, the browser never opens), and a user who was never told
 * about the clipboard has no way back from any of that.
 */
function githubOutcomeMessage(res: {
  ok: boolean;
  error?: string;
  bodyIncluded?: boolean;
  copied?: boolean;
  createdWithGh?: boolean;
  ghFailed?: boolean;
  ghUncertain?: boolean;
  url?: string;
}): Outcome {
  if (res.ghUncertain)
    return {
      ok: false,
      message:
        'Puede que el issue se haya creado; revisa los issues de DevBar en GitHub antes de enviarlo otra vez',
    };
  // gh's path copied the text the user reviewed, not the whole report.
  const copiedText =
    res.createdWithGh || res.ghFailed
      ? 'el texto revisado está en el portapapeles'
      : 'el informe completo sigue en el portapapeles';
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
        // Main judged the reviewed text with the same rule as the dialog.
        message:
          res.error === GH_BODY_EMPTY || res.error === GH_BODY_TOO_LONG
            ? res.error
            : 'No se pudo preparar',
      };
}

async function runAction(
  dlg: HTMLDialogElement,
  action: () => Promise<{
    ok: boolean;
    bodyIncluded?: boolean;
    copied?: boolean;
    createdWithGh?: boolean;
    ghFailed?: boolean;
    ghUncertain?: boolean;
    url?: string;
    error?: string;
  }>,
  success: (res: {
    ok: boolean;
    error?: string;
    bodyIncluded?: boolean;
    copied?: boolean;
    createdWithGh?: boolean;
    ghFailed?: boolean;
    ghUncertain?: boolean;
    url?: string;
  }) => Outcome,
  failure: string,
): Promise<void> {
  // «Volver» stays: closing never stops what is already on its way.
  const buttons = dlg.querySelectorAll<HTMLButtonElement>(
    '.modal-actions button:not([data-back])',
  );
  buttons.forEach((b) => (b.disabled = true));
  try {
    const res = await action();
    // Created, or maybe created: either way gh does not send it again —
    // even when the dialog was closed and reopened meanwhile, which then
    // shows the outcome.
    const outcome = success(res);
    if (res.createdWithGh || res.ghUncertain) {
      issueCreated = true;
      createdMaybe ||= res.ghUncertain === true;
      createdOutcome = outcome;
      createdFrom = previewBody;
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
 * The review of what gh will publish. Closing it hands the focus back to
 * the GitHub button, or to «Volver» while that one is locked.
 */
function showReview(dlg: HTMLDialogElement, open: boolean): void {
  const review = dlg.querySelector<HTMLElement>('[data-gh-review]');
  if (review) review.hidden = !open;
  // The title first: it is what GitHub lists the issue by, and a notice's
  // title may come from an assistant.
  if (open) dlg.querySelector<HTMLInputElement>('[data-gh-title]')?.focus();
}

function focusGithub(dlg: HTMLDialogElement): void {
  const github = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (github && !github.disabled) github.focus();
  else dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
}

/** `about`: the id of the report a notice opened; none for a plain one. */
export function openReportModal(about?: string): void {
  subject = about;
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
    publishing
      ? { ok: false, message: SENDING }
      : issueCreated
        ? createdOutcome
        : null,
  );
  showReview(dlg, false);
  void loadPreview(dlg);
  void loadGhAvailability(dlg);
  lockGithub(dlg);
  if (!dlg.open) dlg.showModal();
  const back = dlg.querySelector<HTMLButtonElement>('[data-back]');
  if (back) back.onclick = () => dlg.close();
  const github = dlg.querySelector<HTMLButtonElement>('[data-github]');
  if (github)
    github.onclick = () => {
      if (github.disabled) return;
      // gh publishes at once: the text is shown for review first.
      if (viaGh) {
        showReview(dlg, true);
        return;
      }
      void runAction(
        dlg,
        () => window.api.reportIssue({ viaGh, ...aboutIt }),
        (res) => githubOutcomeMessage(res),
        'No se pudo preparar',
      );
    };
  const cancel = dlg.querySelector<HTMLButtonElement>('[data-gh-cancel]');
  if (cancel)
    cancel.onclick = () => {
      showReview(dlg, false);
      focusGithub(dlg);
    };
  const publish = dlg.querySelector<HTMLButtonElement>('[data-gh-publish]');
  if (publish)
    publish.onclick = () => {
      if (issueCreated || publishing) return;
      const body =
        dlg.querySelector<HTMLTextAreaElement>('[data-gh-body]')?.value ?? '';
      const title =
        dlg.querySelector<HTMLInputElement>('[data-gh-title]')?.value ?? '';
      const badTitle = ghTitleError(title);
      const invalid = badTitle ?? ghBodyError(body);
      if (invalid) {
        setStatus(dlg, { ok: false, message: invalid });
        dlg
          .querySelector<HTMLElement>(
            badTitle ? '[data-gh-title]' : '[data-gh-body]',
          )
          ?.focus();
        return;
      }
      showReview(dlg, false);
      publishing = true;
      setStatus(dlg, { ok: false, message: SENDING });
      // The GitHub button is locked meanwhile: «Volver» stays usable.
      dlg.querySelector<HTMLButtonElement>('[data-back]')?.focus();
      void runAction(
        dlg,
        () =>
          window.api
            .reportIssue({ viaGh: true, body, title, ...aboutIt })
            .finally(() => {
              publishing = false;
            }),
        (res) => githubOutcomeMessage(res),
        'No se pudo preparar',
      );
    };
  const copy = dlg.querySelector<HTMLButtonElement>('[data-copy]');
  if (copy)
    copy.onclick = () => {
      void runAction(
        dlg,
        () => window.api.copyReport(subject),
        (res) =>
          res.ok
            ? { ok: true, message: 'Informe copiado al portapapeles' }
            : { ok: false, message: 'No se pudo copiar' },
        'No se pudo copiar el informe',
      );
    };
}
