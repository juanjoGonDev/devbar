import { icon } from '../icon.js';
import { openChangelog } from '../changelog.js';
import { openReportModal } from '../report-modal.js';

export interface SidebarNavElements {
  nav: HTMLElement;
  windowTitle: HTMLElement;
  navCollapse: HTMLButtonElement;
  groupsCollapse: HTMLButtonElement;
  groupsTwoPane: HTMLElement;
  /** «Ver todos» in the tray: the Workflows section, on its list. */
  onWorkflows?(): void;
}

export interface SidebarNav {
  showSection(target: string | undefined): void;
}

export function createSidebarNav(els: SidebarNavElements): SidebarNav {
  const navItems = [...document.querySelectorAll<HTMLElement>('.nav-item')];
  const sections = [
    ...document.querySelectorAll<HTMLElement>('.config-section'),
  ];

  function showSection(target: string | undefined): void {
    navItems.forEach((b) =>
      b.classList.toggle('active', b.dataset.target === target),
    );
    sections.forEach((s) =>
      s.classList.toggle('active', s.dataset.section === target),
    );
    // The section name lives in the title bar now. Take it from the nav item so
    // there is exactly one place where a section is named.
    const active = navItems.find((b) => b.dataset.target === target);
    const label =
      active?.querySelector<HTMLElement>('.nav-label')?.textContent?.trim() ??
      '';
    if (label) {
      els.windowTitle.textContent = label;
      document.title = `DevBar — ${label}`;
    }
    try {
      if (target) localStorage.setItem('config-section', target);
    } catch {
      /* localStorage unavailable — session-only nav is fine */
    }
  }

  navItems.forEach((b) =>
    b.addEventListener('click', () => showSection(b.dataset.target)),
  );

  // Dev-only simulation panel. Both the module and its IPC handlers are stripped
  // from packaged builds, so this stays inert there.
  void (async () => {
    if (!(await window.api.isDev())) return;
    const content = document.querySelector<HTMLElement>('.config-content');
    if (!content) return;
    try {
      const { mountDevPanel } = await import('../dev/dev-panel.js');
      const { navButton, section } = mountDevPanel(els.nav, content);
      navItems.push(navButton);
      sections.push(section);
      navButton.addEventListener('click', () => showSection('dev'));
    } catch {
      /* panel absent — nothing to mount */
    }
  })();

  function setNavCollapsed(on: boolean): void {
    els.nav.classList.toggle('collapsed', on);
    els.navCollapse.replaceChildren(
      icon(on ? 'panel-left-open' : 'panel-left-close'),
    );
    try {
      localStorage.setItem('config-nav-collapsed', on ? '1' : '0');
    } catch {
      /* ignore */
    }
  }
  els.navCollapse.addEventListener('click', () =>
    setNavCollapsed(!els.nav.classList.contains('collapsed')),
  );

  // Restore persisted nav state.
  try {
    const saved = localStorage.getItem('config-section');
    if (saved && navItems.some((b) => b.dataset.target === saved)) {
      showSection(saved);
    }
    setNavCollapsed(localStorage.getItem('config-nav-collapsed') === '1');
  } catch {
    /* ignore */
  }

  const aboutGithub = document.getElementById('about-github');
  if (aboutGithub) {
    aboutGithub.addEventListener('click', () =>
      window.api.openExternal('https://github.com/juanjoGonDev/devbar'),
    );
  }

  const reportIssue = document.getElementById('report-issue');
  if (reportIssue instanceof HTMLButtonElement) {
    // The dialog does the talking now: it explains what will be copied,
    // offers a copy-only path and keeps its feedback in place.
    reportIssue.addEventListener('click', () => openReportModal());
  }

  // Collapsible groups list (focus the editor by hiding the list).
  function setGroupsListCollapsed(on: boolean): void {
    els.groupsTwoPane.classList.toggle('list-collapsed', on);
    // Same icon and same semantics as the logs window's sidebar toggle.
    els.groupsCollapse.replaceChildren(
      icon(on ? 'panel-left-open' : 'panel-left-close'),
    );
    try {
      localStorage.setItem('groups-list-collapsed', on ? '1' : '0');
    } catch {
      /* ignore */
    }
  }
  if (els.groupsCollapse && els.groupsTwoPane) {
    els.groupsCollapse.addEventListener('click', () =>
      setGroupsListCollapsed(
        !els.groupsTwoPane.classList.contains('list-collapsed'),
      ),
    );
    try {
      setGroupsListCollapsed(
        localStorage.getItem('groups-list-collapsed') === '1',
      );
    } catch {
      /* ignore */
    }
  }

  // Deep links: the tray version chip jumps to "Acerca de" (+ changelog);
  // a «se ha conectado» notice jumps to «Control remoto», an assistant
  // asking to connect jumps to «MCP»; the tray's
  // «Gestionar workflows» / «Gestionar grupos» jump to those lists.
  if (window.api.onConfigGoto) {
    window.api.onConfigGoto((target) => {
      if (target === 'remote' || target === 'groups' || target === 'mcp')
        showSection(target);
      if (target === 'workflows') {
        showSection('prescripts');
        els.onWorkflows?.();
      }
      if (target === 'about' || target === 'about-changelog')
        showSection('about');
      // A «ha detectado un error/problema» notice: the report it offers.
      if (target.startsWith('report:')) {
        showSection('about');
        openReportModal(target.slice('report:'.length));
      }
      if (target === 'about-changelog') {
        const el = document.getElementById('app-version');
        openChangelog(el ? el.textContent.replace(/^v/, '') : '');
      }
    });
  }

  return { showSection };
}
