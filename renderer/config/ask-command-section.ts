import type {
  AskCommandResult,
  AskCommandState,
} from '../../src/ipc-contract/mcp-api.js';
import { byId } from '../dom.js';

function describe(state: AskCommandState | null): string {
  if (!state) return 'No disponible en esta copia de DevBar.';
  if (!state.installed) return 'No instalado en tu PATH.';
  if (!state.inPath)
    return `Instalado en ${state.location}, pero esa carpeta no está en tu PATH.`;
  return `Instalado: ${state.location}`;
}

export function createAskCommandSection(): void {
  const status = byId('ask-command-status', HTMLElement);
  const toggle = byId('ask-command-toggle', HTMLButtonElement);
  const error = byId('ask-command-error', HTMLElement);
  let current: AskCommandState | null = null;

  const render = (state: AskCommandState | null): void => {
    current = state;
    status.textContent = describe(state);
    toggle.hidden = state === null;
    toggle.textContent = state?.installed
      ? 'Quitar del PATH'
      : 'Instalar el comando devbar';
  };

  const apply = (result: AskCommandResult): void => {
    error.hidden = result.ok;
    if (result.ok) render(result.state);
    else error.textContent = result.error;
  };

  toggle.addEventListener('click', () => {
    toggle.disabled = true;
    const request = current?.installed
      ? window.api.uninstallAskCommand()
      : window.api.installAskCommand();
    void request
      .then(apply, (reason: unknown) =>
        apply({ ok: false, error: String(reason) }),
      )
      .finally(() => {
        toggle.disabled = false;
      });
  });

  void window.api.getAskCommand().then(render, () => render(null));
}
