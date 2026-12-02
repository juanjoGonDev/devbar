import { icon } from '../icon.js';
import type { TrayColor } from '../../src/ipc-contract.js';

/**
 * The dev-only simulation panel: one button per event that is awkward to
 * reproduce by hand, its cards grouped into tabs. Builds its own DOM so
 * `config.html` carries no dev markup and this whole file can be dropped from
 * packaged builds.
 */

type TabId = 'updates' | 'notices' | 'reports' | 'fixtures';

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'updates', label: 'Actualizaciones' },
  { id: 'notices', label: 'Avisos' },
  { id: 'reports', label: 'IA' },
  { id: 'fixtures', label: 'Datos de prueba' },
];
/** The tab a reopened panel lands on: the one used last. */
const TAB_KEY = 'dev-panel-tab';

interface Action {
  label: string;
  hint?: string;
  run(): Promise<unknown>;
  danger?: boolean;
}

interface Group {
  tab: TabId;
  title: string;
  note: string;
  actions: Action[];
}

const TRAY_COLORS: ReadonlyArray<{ label: string; color: TrayColor }> = [
  { label: 'Parado', color: 'stopped' },
  { label: 'Corriendo', color: 'running' },
  { label: 'Warning', color: 'warn' },
  { label: 'Error', color: 'error' },
];

function versionInput(): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'dev-version';
  input.placeholder = 'auto (minor +1)';
  input.setAttribute('aria-label', 'Versión a simular');
  return input;
}

function buildGroups(version: HTMLInputElement, api = window.api): Group[] {
  return [
    {
      tab: 'updates',
      title: 'Actualización disponible',
      note: 'Pone el punto rojo en los chips de versión y en el icono de la barra, y habilita el botón de actualizar en «Acerca de». La comprobación automática no lo pisa mientras esté simulada.',
      actions: [
        {
          label: 'Simular actualización',
          run: () => api.dev.simulateUpdate(version.value.trim() || undefined),
        },
        {
          label: 'Limpiar',
          run: () => api.dev.clearUpdate(),
        },
      ],
    },
    {
      tab: 'updates',
      title: 'Actualización real (end to end)',
      note: 'Construye una copia de ESTE bundle con la versión un minor por encima, la vuelve a firmar y la pasa por el mismo staging que una release: verificación del sello, desempaquetado y el modal que pide permiso. Después, «Reiniciar e instalar» en el modal ejecuta el intercambio real y la app vuelve con la versión nueva; si lo dejas para luego, el botón de «Acerca de» vuelve a abrir el modal, y el intercambio solo empieza al aceptarlo. Solo funciona en una app instalada; deja el bundle instalado en la versión simulada, así que reinstala con install-local:dev cuando termines.',
      actions: [
        {
          label: 'Simular actualización real',
          hint: 'Tarda unos segundos: copia el bundle entero.',
          run: () => api.dev.simulateRealUpdate(),
        },
      ],
    },
    {
      tab: 'updates',
      title: 'Permiso para instalar',
      note: 'El modal que salta por encima de todo cuando una actualización termina de descargarse, como el permiso de los scripts: espera, sin cuenta atrás, hasta que respondes. Aquí es solo para verlo: no hay nada descargado, así que ninguno de los dos botones hace nada más que cerrarlo. Para el recorrido completo, «Simular actualización real».',
      actions: [
        {
          label: 'Pedir permiso para instalar',
          run: () => api.dev.simulateInstallPrompt(),
        },
      ],
    },
    {
      tab: 'notices',
      title: 'Notificaciones',
      note: 'Los avisos siguen la ruta real: nativa de macOS cuando el sistema la acepta, banner propio si no. En un bundle empaquetado y firmado verás la nativa; en desarrollo, el banner. «Reserva» fuerza el banner propio para poder probarlo también donde la nativa funciona. El de éxito pasa por el ajuste «avisar de acciones completadas», así que sirve para comprobar si está activo.',
      actions: [
        { label: 'Aviso simple', run: () => api.dev.simulateBanner(false) },
        { label: 'Aviso con acción', run: () => api.dev.simulateBanner(true) },
        {
          label: 'Reserva (banner propio)',
          run: () => api.dev.simulateFallbackBanner(false),
        },
        {
          label: 'Reserva con acción',
          run: () => api.dev.simulateFallbackBanner(true),
        },
        {
          label: 'Notificación de éxito',
          run: () => api.dev.simulateSuccess(),
        },
      ],
    },
    {
      tab: 'notices',
      title: 'Icono de la barra',
      note: 'Fuerza el color del icono y el contador de errores/avisos de la bandeja sin tener que arrancar procesos ni provocar errores reales. El contador se dibuja sobre el icono en Windows y Linux (como texto al lado, en macOS). «Soltar» devuelve el control al estado real de los procesos.',
      actions: [
        ...TRAY_COLORS.map(({ label, color }) => ({
          label,
          run: () => api.dev.simulateTrayColor(color),
        })),
        {
          label: 'Soltar',
          // Release BOTH overrides — a forced count left in place would
          // keep masking the real tray count after the color was released.
          run: async () => {
            await Promise.all([
              api.dev.simulateTrayColor(null),
              api.dev.simulateTrayCount(null),
            ]);
          },
        },
        {
          label: 'Errores: 5',
          run: () => api.dev.simulateTrayCount(5),
        },
        {
          label: 'Errores: 14',
          run: () => api.dev.simulateTrayCount(14),
        },
        {
          label: 'Errores: 99+',
          hint: 'Cualquier cifra ≥ 100 se pinta como 99+',
          run: () => api.dev.simulateTrayCount(1234),
        },
      ],
    },
    {
      tab: 'notices',
      title: 'Diálogos y avisos',
      note: 'El modal de confirmación de pre-scripts, y los toasts internos (que salen en el desplegable de la barra de menús, no aquí).',
      actions: [
        {
          label: 'Confirmación de pre-script',
          run: () => api.dev.simulatePrescriptConfirm(),
        },
        { label: 'Toast correcto', run: () => api.dev.simulateToast('ok') },
        {
          label: 'Toast de error',
          run: () => api.dev.simulateToast('error'),
          danger: true,
        },
      ],
    },
    {
      tab: 'reports',
      title: 'Reportes de fallos',
      note: 'Por la ruta real y sin esperar a los límites (un aviso por error y sesión, uno cada 30 minutos, uno por IA cada 5 minutos): el error se registra de verdad y sale «DevBar ha detectado un error»; el de la IA propone un borrador de ejemplo, con una mención y un enlace que el reporte debe mostrar solo como código. Los dos quedan en la franja del menú de la bandeja hasta que los envías o descartas, y «Reportar…»/«Revisar…» abre el reporte para revisarlo. Publicarlo crea un issue de verdad.',
      actions: [
        {
          label: 'Simular error detectado',
          run: () => api.dev.errorReport(),
        },
        {
          label: 'Simular reporte de una IA',
          run: () => api.dev.aiReport(),
        },
        { label: 'Vaciar la franja', run: () => api.dev.clearReports() },
      ],
    },
    {
      tab: 'reports',
      title: 'Elementos temporales',
      note: 'Lo que una IA crea con temporary: true se borra cuando ella elige (al cerrar DevBar, al terminar su sesión MCP, tras ejecutarse o en un plazo), y DevBar lo marca con un borde punteado en la bandeja y en Ajustes, con un aviso al pasar el ratón que dice cuándo se borrará. Esto solo pinta esas marcas, cada una con un momento distinto: el primer grupo entero (al cerrar DevBar) y, del segundo, su primer comando (10 min después de ejecutarse), acción (después de ejecutarse) y pre-script (al terminar su sesión), y el primer workflow (en dos días). No crea ni borra nada; «Quitar marcas» deja las reales.',
      actions: [
        {
          label: 'Marcar como temporales',
          run: () => api.dev.temporaryPreview(true),
        },
        {
          label: 'Quitar marcas',
          run: () => api.dev.temporaryPreview(false),
        },
      ],
    },
  ];
}

function nextIndex(key: string, at: number, count: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight') return (at + 1) % count;
  if (key === 'ArrowLeft') return at <= 0 ? count - 1 : at - 1;
  return null;
}

function storedTab(): TabId {
  try {
    const id = localStorage.getItem(TAB_KEY);
    return TABS.find((tab) => tab.id === id)?.id ?? 'updates';
  } catch {
    return 'updates';
  }
}

/**
 * The tab strip and its panels, built like the group editor's: one tab stop
 * (roving tabindex), ←/→ wrap around, Home/End jump to the ends.
 */
function buildTabs(cards: ReadonlyMap<TabId, HTMLElement[]>): HTMLElement[] {
  const list = document.createElement('div');
  list.className = 'detail-tabs dev-tabs';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Simulaciones');
  const tabs = TABS.map(({ id, label }) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'detail-tab';
    tab.id = `dev-tab-${id}`;
    tab.textContent = label;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `dev-panel-${id}`);
    const panel = document.createElement('div');
    panel.className = 'detail-panel';
    panel.id = `dev-panel-${id}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.append(...(cards.get(id) ?? []));
    list.append(tab);
    return { id, tab, panel };
  });
  const select = (id: TabId): void => {
    for (const entry of tabs) {
      const on = entry.id === id;
      entry.tab.setAttribute('aria-selected', String(on));
      entry.tab.tabIndex = on ? 0 : -1;
      entry.panel.hidden = !on;
    }
    try {
      localStorage.setItem(TAB_KEY, id);
    } catch {
      /* the tab is only a convenience */
    }
  };
  tabs.forEach(({ id, tab }, at) => {
    tab.addEventListener('click', () => select(id));
    tab.addEventListener('keydown', (event) => {
      const next = nextIndex(event.key, at, tabs.length);
      const target = next === null ? undefined : tabs[next];
      if (!target) return;
      event.preventDefault();
      select(target.id);
      target.tab.focus();
    });
  });
  select(storedTab());
  return [list, ...tabs.map(({ panel }) => panel)];
}

function buildSection(version: HTMLInputElement): HTMLElement {
  const section = document.createElement('section');
  section.className = 'config-section';
  section.dataset.section = 'dev';

  const title = document.createElement('h1');
  title.className = 'section-title';
  title.textContent = 'Dev';
  section.appendChild(title);

  const intro = document.createElement('p');
  intro.className = 'muted small';
  intro.textContent =
    'Solo en desarrollo. Dispara eventos difíciles de reproducir a mano para poder verlos sin esperar a que ocurran.';
  section.appendChild(intro);

  const cards = new Map<TabId, HTMLElement[]>(TABS.map(({ id }) => [id, []]));
  for (const group of buildGroups(version)) {
    const card = document.createElement('section');
    card.className = 'settings-card';

    const heading = document.createElement('h2');
    heading.textContent = group.title;
    card.appendChild(heading);

    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = group.note;
    card.appendChild(note);

    const row = document.createElement('div');
    row.className = 'dev-actions';
    if (group.title === 'Actualización disponible') row.appendChild(version);
    for (const action of group.actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action.danger ? 'danger' : '';
      button.textContent = action.label;
      // installTooltips() takes `title` over and draws the styled bubble.
      if (action.hint) button.title = action.hint;
      button.addEventListener('click', () => {
        button.disabled = true;
        void action
          .run()
          .catch(() => {
            /* handler missing (packaged) — nothing to surface here */
          })
          .finally(() => {
            button.disabled = false;
          });
      });
      row.appendChild(button);
    }
    card.appendChild(row);
    cards.get(group.tab)?.push(card);
  }
  cards.get('fixtures')?.push(buildFixtureCard());
  section.append(...buildTabs(cards));
  return section;
}

const FIXTURE_NOTE =
  'Sustituye tus grupos y workflows por un juego de prueba: servicios que escriben cada segundo, avisos y errores, mucha salida, fallos al arrancar (código 1, comando inexistente, carpeta inexistente), acciones correctas, fallidas y lentas, y unos 25 workflows de todo tipo (arranque, programados, manuales, ramas, paralelos, uno grande, scripts lentos, con avisos, que fallan o exceden su tiempo) con últimas ejecuciones de cada estado. Sirve para ver la barra, la configuración y la lista de workflows llenas. Lo tuyo no se toca: grupos, workflows e historial quedan ocultos y sin cambios, y tus procesos siguen corriendo. Lo que edites mientras tanto solo cambia el juego de prueba y se pierde al quitarlo (también al reiniciar); exportar lleva siempre tu configuración real e importar queda bloqueado. Al quitarlo se cancelan sus workflows y se paran todos sus procesos.';

/** "Repetir ×N" as the main process takes it: a whole number, 1 to 20. */
function clampRepeat(raw: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return 1;
  return Math.min(20, Math.max(1, value));
}

/** The "Grupos y workflows de prueba" card: a load/remove toggle and the copy count. */
function buildFixtureCard(api = window.api): HTMLElement {
  const card = document.createElement('section');
  card.className = 'settings-card';
  const heading = document.createElement('h2');
  heading.textContent = 'Grupos y workflows de prueba';
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = FIXTURE_NOTE;

  const row = document.createElement('div');
  row.className = 'dev-actions';
  const label = document.createElement('label');
  label.className = 'dev-repeat-label';
  label.textContent = 'Repetir ×';
  const repeat = document.createElement('input');
  repeat.type = 'number';
  repeat.className = 'dev-repeat';
  repeat.min = '1';
  repeat.max = '20';
  repeat.value = '1';
  repeat.setAttribute('aria-label', 'Repetir ×N');
  label.appendChild(repeat);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  row.append(label, toggle);

  const status = document.createElement('p');
  status.className = 'muted small dev-fixture-status';
  let active = false;

  function show(next: { active: boolean; repeat: number }): void {
    active = next.active;
    repeat.value = String(next.repeat);
    toggle.textContent = active
      ? 'Quitar grupos de prueba'
      : 'Cargar grupos de prueba';
    status.textContent = active
      ? `Activo: ${next.repeat} ${next.repeat === 1 ? 'copia' : 'copias'} del juego de prueba.`
      : '';
  }
  show({ active: false, repeat: 1 });

  toggle.addEventListener('click', () => {
    const copies = clampRepeat(repeat.value);
    toggle.disabled = true;
    void api.dev
      .setFixtureGroups(!active, copies)
      .then((result) => {
        show(result);
        if (!result.ok && result.error) status.textContent = result.error;
      })
      .catch(() => {
        /* handler missing (packaged) — nothing to surface here */
      })
      .finally(() => {
        toggle.disabled = false;
      });
  });
  // Config may open while the test groups are already on. Deferred so a
  // bridge without the call (packaged) rejects here instead of throwing
  // out of the mount.
  void Promise.resolve()
    .then(() => api.dev.fixtureGroupsStatus())
    .then(show)
    .catch(() => {
      /* handler missing (packaged) */
    });

  card.append(heading, note, row, status);
  return card;
}

function buildNavButton(): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'nav-item';
  button.dataset.target = 'dev';
  button.setAttribute('aria-label', 'Dev');
  const ico = document.createElement('span');
  ico.className = 'nav-ico';
  ico.setAttribute('aria-hidden', 'true');
  ico.append(icon('flask-conical'));
  const label = document.createElement('span');
  label.className = 'nav-label';
  label.textContent = 'Dev';
  button.append(ico, label);
  return button;
}

export interface DevPanelMount {
  navButton: HTMLElement;
  section: HTMLElement;
}

/** Injects the panel and hands its two nodes back for config.ts to register. */
export function mountDevPanel(
  nav: HTMLElement,
  content: HTMLElement,
): DevPanelMount {
  const navButton = buildNavButton();
  const section = buildSection(versionInput());
  nav.appendChild(navButton);
  content.appendChild(section);
  return { navButton, section };
}
