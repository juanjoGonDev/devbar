/**
 * The logs window.
 *
 * What is left here is only the wiring: pull the panes in, tell them what the
 * window was opened for, and route what main pushes. Everything the window
 * actually DOES lives under `renderer/logs/` — the line pane, the sidebar, the
 * silenced popover, the scope switcher — each small enough to read in one sitting
 * and testable without the others.
 */
import './report-uncaught.js';
import { initTheme } from './theme.js';
import { hydrateIcons } from './icon.js';
import { watchCustomIcons } from './custom-icons.js';
import { installTooltips } from './tooltip.js';
import { logsParams } from './logs/params.js';
import { installNav, view } from './logs/view.js';
import { filterBy } from './logs/find.js';
import { rerenderExistingLines } from './logs/pane.js';
import { renderSilencePopover } from './logs/silence-popover.js';
import { jumpToLine, openScope, selectLog } from './logs/scope.js';
import { refreshSidebar } from './logs/sidebar.js';
import { renderHeaderRunState } from './logs/header.js';
import { adoptGroupStates } from './logs/port-pill.js';
import { receivePush } from './logs/stream.js';
import './logs/selection-ui.js';
import './logs/row-actions.js';
import './logs/footer.js';
import './logs/menu.js';
import './logs/find-toggle.js';
import { terminalView } from './logs/terminal.js';
import { invalidateActivity } from './logs/activity.js';
import { DEFAULT_MAX_LOG_LINES } from '../src/domain-types.js';

initTheme();
hydrateIcons(document);

// A detached window shows a single log and hides the sidebar; the shared
// window keeps the sidebar and swaps the visible log in place.
if (logsParams.isDetached) document.body.classList.add('detached');
view.processId = logsParams.processId;

// A row that opens another scope cannot import the switcher back without
// closing a cycle, so the switcher is handed to it here instead.
installNav({ openScope, jumpToLine });

// ─────────────────────────── Bootstrap ───────────────────────────
(async () => {
  // Retention bounds what the renderer HOLDS; the window decides what it draws.
  const settings = await window.api.getSettings();
  view.globalRetention = settings?.maxLogLines || DEFAULT_MAX_LOG_LINES;
  view.memoryCap = view.globalRetention;
  await refreshSidebar();
  if (logsParams.scope) {
    // A merged scope never goes through `selectLog`, the one that applies a
    // filter the entry point carried, so it is applied here.
    if (logsParams.filter) filterBy(logsParams.filter);
    await openScope(
      logsParams.scope,
      logsParams.level ? [logsParams.level] : [],
    );
  } else if (view.processId) {
    await selectLog(
      view.processId,
      logsParams.filter || undefined,
      logsParams.level ?? undefined,
    );
    if (logsParams.terminal && logsParams.processId)
      terminalView.prefer(logsParams.processId);
  }
})();

// Main asks the shared window to switch (or a detached one to re-filter).
window.api.onLogsSelect((payload) => {
  if (payload.scope) {
    void openScope(
      payload.scope === 'group' && payload.groupId
        ? { kind: 'group', groupId: payload.groupId }
        : { kind: 'all' },
      payload.level ? [payload.level] : [],
    );
    return;
  }
  const pid = payload.processId;
  if (!pid) return;
  if (logsParams.isDetached) {
    if (pid !== view.processId || payload.filter === undefined) return;
    filterBy(payload.filter);
    return;
  }
  if (payload.terminal && pid === view.processId) {
    terminalView.prefer(pid);
    return;
  }
  void selectLog(pid, payload.filter, payload.level ?? undefined).then(() => {
    if (payload.terminal) terminalView.prefer(pid);
  });
});

window.api.onLog((payload) => {
  if (!payload) return;
  receivePush(payload);
});

// The header's port pill reads the same group states `onUpdate` pushes; the
// first read only counts until a push has already said something newer.
let statesPushed = false;
void window.api.getGroupStates().then((states) => {
  if (statesPushed) return;
  adoptGroupStates(states);
  renderHeaderRunState();
});

// Any state change (start, stop, new warn/error) → refresh the live numbers.
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
window.api.onUpdate((states) => {
  statesPushed = true;
  adoptGroupStates(states);
  renderHeaderRunState(); // a port opening or closing shows at once
  rerenderExistingLines();
  renderSilencePopover(); // patterns may have just been added or removed
  invalidateActivity(); // a silenced warning no longer colours its bar
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshSidebar().then(() => terminalView.sync());
  }, 250);
});

installTooltips();
watchCustomIcons();
