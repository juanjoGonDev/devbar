import { mountTerminal } from '../terminal/xterm-host.js';
import { isRunning } from '../log-status.js';
import { terminalEl, terminalToggleBtn } from './elements.js';
import { readPref, writePref } from './row-prefs.js';
import { createTerminalView, systemOf } from './terminal-view.js';
import { installScopeHooks, itemById, view } from './view.js';

const VIEW_KEY = 'devbar.logs.view';

export const terminalView = createTerminalView({
  button: terminalToggleBtn,
  container: terminalEl,
  api: window.api,
  mount: mountTerminal,
  watched: () => {
    const id = view.processId;
    if (!id) return null;
    const item = itemById(id);
    return {
      id,
      startedAt: item?.startedAt ?? view.watchedStartedAt,
      running: item ? isRunning(item) : true,
    };
  },
  hasFocus: () => document.hasFocus(),
  system: systemOf(window.api.platform, window.api.systemVersion),
  readPreference: () => readPref(VIEW_KEY) !== 'lines',
  writePreference: (terminal) =>
    writePref(VIEW_KEY, terminal ? 'terminal' : 'lines'),
  onModeChange: (terminal) =>
    document.body.classList.toggle('terminal-mode', terminal),
});

installScopeHooks({ shown: () => terminalView.sync() });
terminalToggleBtn.addEventListener('click', () => terminalView.toggle());
window.api.onTerminalData((chunk) => terminalView.receive(chunk));
new ResizeObserver(() => terminalView.refit()).observe(terminalEl);
window.addEventListener('focus', () => terminalView.focused());
