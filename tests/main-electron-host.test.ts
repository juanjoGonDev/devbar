import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  isPackaged: false,
  dark: false,
  focused: null as {
    isDestroyed: () => boolean;
    getBounds: () => unknown;
  } | null,
  themeListeners: [] as (() => void)[],
  calls: [] as string[],
  loginItem: { wasOpenedAtLogin: true },
  emptyImage: true,
  /** What the next clipboard write rejects with; `null` resolves it. */
  clipboardError: null as Error | null,
  /** A write the test settles itself; wins over `clipboardError`. */
  clipboardWrite: null as Promise<void> | null,
  /** gh runs until it is killed, instead of failing at once. */
  ghHangs: false,
  /** The PATH gh is looked up on: a dir holding a stand-in gh file. */
  ghPath: '',
  /** The arguments of every gh run. */
  ghArgs: [] as string[][],
}));

// gh is found on every machine, CI included, as a stand-in file.
vi.mock('../src/path-helper.js', async (importActual) => ({
  ...(await importActual<typeof import('../src/path-helper.js')>()),
  enhancedEnv: () => ({ PATH: electron.ghPath }),
}));

// gh never really runs here: it fails as if GitHub answered an error.
vi.mock('node:child_process', async (importActual) => {
  const actual = await importActual<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (file: string, ...rest: unknown[]) => {
      if (!/[\\/]gh(\.exe)?$/u.test(file))
        return (actual.execFile as (...a: unknown[]) => unknown)(file, ...rest);
      const callback = rest.at(-1) as (error: Error, stdout: string) => void;
      electron.ghArgs.push(rest[0] as string[]);
      const { signal } = rest[1] as { signal?: AbortSignal };
      if (electron.ghHangs)
        signal?.addEventListener('abort', () =>
          callback(new Error('The operation was aborted'), ''),
        );
      else queueMicrotask(() => callback(new Error('gh: HTTP 502'), ''));
      return {};
    },
  };
});

vi.mock('electron', () => {
  const display = (x: number) => ({
    workArea: { x, y: 25, width: 1440, height: 875 },
    bounds: { x, y: 0, width: 1440, height: 900 },
    workAreaSize: { width: 1440, height: 875 },
  });
  return {
    app: {
      get isPackaged() {
        return electron.isPackaged;
      },
      getPath: (name: string) => `/paths/${name}`,
      getVersion: () => '1.2.0',
      quit: () => electron.calls.push('quit'),
      relaunch: () => electron.calls.push('relaunch'),
      exit: (code: number) => electron.calls.push(`exit:${code}`),
      setLoginItemSettings: (settings: unknown) =>
        electron.calls.push(`login:${JSON.stringify(settings)}`),
      getLoginItemSettings: () => electron.loginItem,
      on: (event: string) => electron.calls.push(`app.on:${event}`),
    },
    BrowserWindow: class {
      static getFocusedWindow(): unknown {
        return electron.focused;
      }
      static fromWebContents(sender: unknown): unknown {
        return sender === 'known' ? 'owner' : null;
      }
      options: unknown;
      constructor(options: unknown) {
        this.options = options;
        electron.calls.push('new BrowserWindow');
      }
      isDestroyed(): boolean {
        return false;
      }
      getBounds(): unknown {
        return { x: 0, y: 0, width: 100, height: 100 };
      }
    },
    clipboard: {
      // Electron >= 45: the main-process write is asynchronous.
      writeText: (text: string): Promise<void> => {
        electron.calls.push(`clipboard:${text}`);
        if (electron.clipboardWrite) return electron.clipboardWrite;
        return electron.clipboardError
          ? Promise.reject(electron.clipboardError)
          : Promise.resolve();
      },
    },
    dialog: {
      showMessageBox: (...args: unknown[]) => {
        electron.calls.push(`messageBox:${args.length}`);
        return Promise.resolve({ response: 0 });
      },
      showOpenDialog: (...args: unknown[]) => {
        electron.calls.push(`openDialog:${args.length}`);
        return Promise.resolve({ canceled: true, filePaths: [] });
      },
      showSaveDialog: (...args: unknown[]) => {
        electron.calls.push(`saveDialog:${args.length}`);
        return Promise.resolve({ canceled: true });
      },
    },
    nativeImage: {
      createEmpty: () => ({ empty: true, isEmpty: () => true }),
      createFromPath: () => ({ isEmpty: () => electron.emptyImage }),
    },
    nativeTheme: {
      get shouldUseDarkColors() {
        return electron.dark;
      },
      on: (_event: string, listener: () => void) =>
        electron.themeListeners.push(listener),
    },
    screen: {
      getDisplayMatching: () => display(0),
      getAllDisplays: () => [
        { ...display(0), id: 1 },
        { ...display(1440), id: 2 },
      ],
      getDisplayNearestPoint: () => display(1440),
      getCursorScreenPoint: () => ({ x: 1500, y: 100 }),
    },
    shell: {
      openExternal: (url: string) => {
        electron.calls.push(`external:${url}`);
        return Promise.resolve();
      },
      openPath: (target: string) => {
        electron.calls.push(`openPath:${target}`);
        return Promise.resolve('');
      },
      showItemInFolder: (target: string) =>
        electron.calls.push(`showItem:${target}`),
    },
  };
});

const { createElectronHost } = await import('../src/main/electron-host.js');

let dir: string;

const HOME = os.homedir();
/** What a notice offered to report, as main keeps it. */
const assistantSubject = {
  kind: 'assistant' as const,
  client: 'Claude Code',
  title: `start falla en ${HOME}/app`,
  description: 'Responde un error interno.',
};

function host(overrides: { dialogOwner?: () => never } = {}) {
  return createElectronHost({
    dirname: dir,
    themePreference: () => 'auto',
    dialogOwner: overrides.dialogOwner ?? (() => null),
  });
}

/** The title gh was asked to publish last. */
const ghTitle = (): string | undefined => {
  const args = [...electron.ghArgs]
    .reverse()
    .find((a) => a.includes('--title'));
  return args?.[args.indexOf('--title') + 1];
};

describe('src/main/electron-host.ts', () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbar-host-'));
    fs.mkdirSync(path.join(dir, '..', 'assets'), { recursive: true });
    electron.ghPath = path.join(dir, 'bin');
    fs.mkdirSync(electron.ghPath);
    fs.writeFileSync(
      path.join(
        electron.ghPath,
        process.platform === 'win32' ? 'gh.exe' : 'gh',
      ),
      '',
    );
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('paths', () => {
    it('resolves bundled renderer, asset and preload paths', () => {
      const h = host();
      expect(h.rendererFile('logs.html')).toBe(
        path.join(dir, '..', 'renderer', 'logs.html'),
      );
      expect(h.assetFile('icon.png')).toBe(
        path.join(dir, '..', 'assets', 'icon.png'),
      );
      expect(h.preloadPath).toBe(path.join(dir, 'preload.cjs'));
    });

    it('reports the dev panel as absent when its files did not ship', () => {
      expect(host().devPanelAvailable).toBe(false);
    });

    it('reports the dev panel as present when they did', () => {
      fs.mkdirSync(path.join(dir, 'dev'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dev', 'dev-ipc.js'), '');
      expect(host().devPanelAvailable).toBe(true);
      fs.rmSync(path.join(dir, 'dev'), { recursive: true, force: true });
    });

    it('uses Electron own logs dir in a dev run', () => {
      expect(host().logFilePath()).toBe(path.join('/paths/logs', 'app.log'));
    });

    it('serves the updates and downloads directories', () => {
      const h = host();
      expect(h.updatesDir().endsWith('updates')).toBe(true);
      expect(h.downloadsDir()).toBe('/paths/downloads');
    });
  });

  describe('displays', () => {
    it('follows the cursor when no window has focus', () => {
      expect(host().workArea().x).toBe(1440);
    });

    it('follows the focused window instead', () => {
      electron.focused = {
        isDestroyed: () => false,
        getBounds: () => ({ x: 0, y: 0, width: 10, height: 10 }),
      };
      expect(host().workArea().x).toBe(0);
      electron.focused = null;
    });

    it('serves the work area of the display a rectangle sits on', () => {
      const h = host();
      const rect = { x: 0, y: 0, width: 10, height: 10 };
      expect(h.workAreaFor(rect).height).toBe(875);
      expect(h.displayMatching(rect).bounds.height).toBe(900);
    });

    it('lists every display by id and work area, for a pinned popover', () => {
      expect(
        host()
          .displays()
          .map((d) => [d.id, d.workArea.x]),
      ).toEqual([
        [1, 0],
        [2, 1440],
      ]);
    });
  });

  describe('windows and theming', () => {
    it('constructs a BrowserWindow from the options it is given', () => {
      electron.calls.length = 0;
      host().createWindow({ width: 100 });
      expect(electron.calls).toEqual(['new BrowserWindow']);
    });

    it('resolves the theme through the OS in auto mode', () => {
      expect(host().background()).toBe('#f5f5f7');
      electron.dark = true;
      expect(host().background()).toBe('#1e1e1e');
      electron.dark = false;
    });

    it('subscribes to appearance flips', () => {
      const listener = vi.fn();
      host().onThemeUpdated(listener);
      electron.themeListeners.at(-1)?.();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('falls back to an empty icon when the asset is missing', () => {
      expect(host().windowIcon()).toMatchObject({ empty: true });
    });

    it('falls back to an empty icon when the file will not decode', () => {
      const icon = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
      fs.writeFileSync(path.join(dir, '..', 'assets', icon), 'x');
      expect(host().windowIcon()).toMatchObject({ empty: true });
    });

    it('uses the real icon once it decodes', () => {
      const icon = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
      fs.writeFileSync(path.join(dir, '..', 'assets', icon), 'x');
      electron.emptyImage = false;
      expect(host().windowIcon()).not.toMatchObject({ empty: true });
      electron.emptyImage = true;
    });
  });

  describe('confirmLogo', () => {
    it('degrades to an empty string when the asset cannot be read', () => {
      fs.rmSync(path.join(dir, '..', 'assets', 'icon.png'), { force: true });
      const h = host();
      expect(h.confirmLogo()).toBe('');
      expect(h.confirmLogo()).toBe(''); // cached
    });

    it('encodes the logo as a data URL', () => {
      fs.writeFileSync(path.join(dir, '..', 'assets', 'icon.png'), 'PNG');
      expect(host().confirmLogo()).toBe(
        `data:image/png;base64,${Buffer.from('PNG').toString('base64')}`,
      );
    });
  });

  describe('dialogs', () => {
    const shownWindow = {
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    };

    it('parents a dialog on the owner window when there is one', async () => {
      electron.calls.length = 0;
      const h = host({ dialogOwner: () => shownWindow as never });
      await h.messageBox({ message: 'x' });
      await h.openDialog({});
      await h.saveDialog({});
      expect(electron.calls).toEqual([
        'messageBox:2',
        'openDialog:2',
        'saveDialog:2',
      ]);
    });

    it('never parents a dialog on a hidden window', async () => {
      // A dialog owned by a hidden window (the tray popover once it closed)
      // can open invisible on some Linux window managers: the click then
      // looks like it did nothing.
      electron.calls.length = 0;
      const hidden = { ...shownWindow, isVisible: () => false };
      const h = host({ dialogOwner: () => hidden as never });
      await h.messageBox({ message: 'x' });
      expect(electron.calls).toEqual(['messageBox:1']);
    });

    it('falls back to the focused window when the owner is hidden', async () => {
      electron.calls.length = 0;
      const hidden = { ...shownWindow, isVisible: () => false };
      electron.focused = shownWindow;
      const h = host({ dialogOwner: () => hidden as never });
      await h.messageBox({ message: 'x' });
      electron.focused = null;
      expect(electron.calls).toEqual(['messageBox:2']);
    });

    it('opens ownerless when nothing can parent it', async () => {
      electron.calls.length = 0;
      const h = host();
      await h.messageBox({ message: 'x' });
      await h.openDialog({});
      await h.saveDialog({});
      await h.folderDialog({});
      expect(electron.calls).toEqual([
        'messageBox:1',
        'openDialog:1',
        'saveDialog:1',
        'openDialog:1',
      ]);
    });

    it('parents a dirty-close prompt on the window that asked', async () => {
      electron.calls.length = 0;
      const h = host();
      await h.messageBoxForSender('known', { message: 'x' });
      await h.messageBoxForSender('other', { message: 'x' });
      expect(electron.calls).toEqual(['messageBox:2', 'messageBox:1']);
    });
  });

  describe('files', () => {
    it('reads, writes and removes', () => {
      const h = host();
      const file = path.join(dir, 'note.txt');
      h.files.writeText(file, 'hola');
      expect(h.files.readText(file)).toBe('hola');
      h.removeFile(file);
      expect(fs.existsSync(file)).toBe(false);
      h.writeFile(file, 'again');
      expect(fs.readFileSync(file, 'utf8')).toBe('again');
      h.removeFile(file);
    });

    it('serves the updater its own file operations', () => {
      const h = host();
      const staging = path.join(dir, 'updates', '1.3.0');
      h.updaterFs.mkdirSync(staging);
      expect(h.updaterFs.readdirSync(path.join(dir, 'updates'))).toEqual([
        '1.3.0',
      ]);
      expect(h.updaterFs.isDirectory(staging)).toBe(true);
      h.updaterFs.rmSync(path.join(dir, 'updates'), {
        recursive: true,
        force: true,
      });
      expect(fs.existsSync(path.join(dir, 'updates'))).toBe(false);
    });

    it('returns null for an Info.plist it cannot read', () => {
      expect(host().updaterFs.readInstalledPlist('/nowhere')).toBeNull();
    });

    it('reads an Info.plist that is there', () => {
      const bundle = path.join(dir, 'DevBar.app');
      fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
      fs.writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), '<plist/>');
      expect(host().updaterFs.readInstalledPlist(bundle)).toBe('<plist/>');
    });
  });

  describe('os integration', () => {
    it('does nothing in a dev run', () => {
      electron.calls.length = 0;
      host().applyAutostart(true);
      expect(electron.calls).toEqual([]);
    });

    it('registers a packaged build through the layer its platform uses', () => {
      // The three-way branch itself is covered platform-independently in
      // main-os-integration.test.ts against a fake host. What this asserts is
      // the wiring: macOS and Windows go through Electron's login item, and
      // Linux deliberately does NOT — it writes an XDG autostart entry, so
      // seeing a login-item call here would mean the branch was wired wrong.
      electron.isPackaged = true;
      electron.calls.length = 0;
      host().applyAutostart(true);
      const loginCalls = electron.calls.filter((call) =>
        call.startsWith('login:'),
      );
      if (process.platform === 'linux') expect(loginCalls).toEqual([]);
      else expect(loginCalls[0]).toMatch(/^login:/);
      electron.isPackaged = false;
    });

    it('answers the login-launch question', () => {
      expect(typeof host().wasOpenedAtLogin()).toBe('boolean');
    });

    it('spawns a detached child that can be released', () => {
      const child = host().spawnDetached('devbar-nonexistent-binary', []);
      child.once('error', () => undefined);
      expect(() => child.unref()).not.toThrow();
    });
  });

  describe('app surface', () => {
    it('exposes the version, quit, exit and the shell openers', async () => {
      electron.calls.length = 0;
      const h = host();
      expect(h.appVersion()).toBe('1.2.0');
      h.appQuit();
      h.appExit(3);
      h.openExternal('https://devbar.test');
      await h.openExternalAsync('https://devbar.test/2');
      await h.openPath('/tmp/a.dmg');
      expect(electron.calls).toEqual([
        'quit',
        'exit:3',
        'external:https://devbar.test',
        'external:https://devbar.test/2',
        'openPath:/tmp/a.dmg',
      ]);
    });

    it('serves the update flow its OS actions', async () => {
      electron.calls.length = 0;
      const h = host();
      h.relaunch();
      await h.copyText('sudo apt install /tmp/a.deb');
      h.showItemInFolder('/tmp/a.deb');
      expect(electron.calls).toEqual([
        'relaunch',
        'clipboard:sudo apt install /tmp/a.deb',
        'showItem:/tmp/a.deb',
      ]);
      const file = path.join(dir, 'DevBar.AppImage');
      fs.writeFileSync(file, '');
      if (process.platform !== 'win32') {
        h.makeExecutable(file);
        expect(fs.statSync(file).mode & 0o111).not.toBe(0);
      }
      expect(h.pathExists(file)).toBe(true);
      expect(h.pathExists(path.join(dir, 'missing'))).toBe(false);
      await expect(
        h.runProcess(process.execPath, ['-e', 'process.exit(0)']),
      ).resolves.toMatchObject({ code: 0 });
    });

    it('works out once how this copy was installed', async () => {
      const h = host();
      const shape = await h.linuxInstallShape();
      expect(['appImage', 'deb', 'other']).toContain(shape);
      await expect(h.linuxInstallShape()).resolves.toBe(shape);
    });

    it('reports the process identity the modules branch on', () => {
      const h = host();
      expect(h.platform).toBe(process.platform);
      expect(h.arch).toBe(process.arch);
      expect(h.pid).toBe(process.pid);
      expect(typeof h.isMac).toBe('boolean');
      expect(typeof h.isLinux).toBe('boolean');
      expect(typeof h.desktop).toBe('string');
      expect(typeof h.sessionType).toBe('string');
      // Only a Linux Wayland session runs natively; this suite never is one.
      expect(h.nativeWayland).toBe(false);
    });
  });
  describe('the keychain', () => {
    // Ad-hoc signed builds are a new app to macOS on every update, so the
    // keychain item one sealed with is not one the next can open: «Control
    // remoto» keeps its key in the user-only config file instead.
    it('offers no safeStorage to seal secrets with', () => {
      expect(host()).not.toHaveProperty('safeStorage');
    });
  });

  describe('bug report and crash hooks', () => {
    it('previews the report with its problem counts, copying nothing', () => {
      const preview = host().reportPreview();
      expect(preview.text).toContain('### Entorno');
      expect(preview.text).toContain('### Errores y avisos recientes');
      expect(preview).toMatchObject({ errors: 0, warnings: 0 });
      // What gh would publish: the same report, fitted to GitHub's limit.
      expect(preview.ghBody).toBe(preview.text);
    });

    it("previews a notice's report with its title and where it came from", () => {
      const preview = host().reportPreview(assistantSubject);
      expect(preview.text).toContain('generado por un asistente de IA');
      expect(preview.title).toBe(
        `start falla en ~/app — DevBar 1.2.0 (${process.platform}-${process.arch})`,
      );
      expect(preview.origin).toEqual({
        kind: 'assistant',
        client: 'Claude Code',
      });
    });

    it('previews a plain report without a notice', () => {
      const preview = host().reportPreview();
      expect(preview.title).toMatch(/^Reporte de fallo — DevBar /);
      expect(preview.origin).toBeUndefined();
    });

    it("opens GitHub on a notice's report, its title redacted", async () => {
      electron.calls.length = 0;
      const report = await host().reportIssue(false, undefined, {
        subject: assistantSubject,
      });
      expect(electron.calls[0]).toContain('Responde un error interno.');
      expect(new URL(report.url).searchParams.get('title')).toMatch(
        /^start falla en ~\/app — DevBar /,
      );
    });

    it('publishes the title the user reviewed, redacted and on one line', async () => {
      electron.ghArgs.length = 0;
      const report = await host().reportIssue(true, 'Revisado', {
        subject: assistantSubject,
        title: `Mi título\nen ${HOME}/x`,
      });
      expect(ghTitle()).toBe('Mi título en ~/x');
      // gh failed (the fake): the form opens with that same title.
      expect(new URL(report.url).searchParams.get('title')).toBe(
        'Mi título en ~/x',
      );
    });

    it("publishes a notice's own title, redacted, when none was reviewed", async () => {
      electron.ghArgs.length = 0;
      const report = await host().reportIssue(true, 'Revisado', {
        subject: assistantSubject,
      });
      expect(ghTitle()).toMatch(/^start falla en ~\/app — DevBar /);
      expect(new URL(report.url).searchParams.get('title')).toBe(ghTitle());
    });

    it('copies the text the dialog shows, redacted again', async () => {
      electron.calls.length = 0;
      const token = `ghp_${'a'.repeat(36)}`;
      await host().copyReport(undefined, `pegado: ${token}`);
      expect(electron.calls).toHaveLength(1);
      expect(electron.calls[0]).toContain('pegado:');
      expect(electron.calls[0]).not.toContain(token);
    });

    it("copies a notice's report alone", async () => {
      electron.calls.length = 0;
      await host().copyReport(assistantSubject);
      expect(electron.calls[0]).toContain('Responde un error interno.');
    });

    it('copies the report before answering the issue URL to open', async () => {
      electron.calls.length = 0;
      const report = await host().reportIssue();
      expect(report.url).toMatch(/^https:\/\/github\.com\/.+\/issues\/new/);
      expect(electron.calls).toEqual([expect.stringContaining('clipboard:')]);
      expect(electron.calls[0]).toContain('### Entorno');
    });

    it('falls back to the text the user reviewed when gh cannot publish it', async () => {
      electron.calls.length = 0;
      const reviewed = 'Revisado a mano, sin la línea privada';
      const report = await host().reportIssue(true, reviewed);
      expect(report.ghFailed).toBe(true);
      expect(electron.calls).toEqual([`clipboard:${reviewed}`]);
      expect(report.bodyIncluded).toBe(true);
      expect(new URL(report.url).searchParams.get('body')).toBe(reviewed);
    });

    it('ends a gh run when DevBar quits, as an issue that may exist, and starts no other', async () => {
      electron.ghHangs = true;
      try {
        const h = host();
        const publishing = h.reportIssue(true, 'Revisado');
        // Once gh is running: past the clipboard write.
        await new Promise((resolve) => setImmediate(resolve));
        h.abortReport();
        await expect(publishing).resolves.toMatchObject({
          ghUncertain: true,
          quitting: true,
        });
        electron.calls.length = 0;
        await expect(h.reportIssue(true, 'Otro')).rejects.toThrow(
          'DevBar se está cerrando',
        );
        await expect(h.reportIssue()).rejects.toThrow(
          'DevBar se está cerrando',
        );
        expect(electron.calls).toEqual([]); // nothing copied either
      } finally {
        electron.ghHangs = false;
      }
    });

    it('redacts again a secret typed into the reviewed text', async () => {
      electron.calls.length = 0;
      const token = `ghp_${'a'.repeat(36)}`;
      await host().reportIssue(true, `pegado: ${token}`);
      expect(electron.calls).toHaveLength(1);
      expect(electron.calls[0]).not.toContain(token);
    });

    it('fails the issue report when the clipboard write is refused', async () => {
      electron.clipboardError = new Error('clipboard busy');
      try {
        await expect(host().reportIssue()).rejects.toThrow('clipboard busy');
      } finally {
        electron.clipboardError = null;
      }
    });

    it('copies the report alone, answering ok once it is written', async () => {
      electron.calls.length = 0;
      await expect(host().copyReport()).resolves.toEqual({ ok: true });
      expect(electron.calls).toEqual([expect.stringContaining('### Entorno')]);
    });

    it('holds both reports until the clipboard write completes', async () => {
      let finishWrite = (): void => {};
      electron.clipboardWrite = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      try {
        const h = host();
        const settled: string[] = [];
        const issue = h.reportIssue().finally(() => settled.push('issue'));
        const copy = h.copyReport().finally(() => settled.push('copy'));
        // Every pending microtask has run by the next macrotask.
        await new Promise((resolve) => setImmediate(resolve));
        expect(settled).toEqual([]);
        finishWrite();
        expect((await issue).url).toMatch(
          /^https:\/\/github\.com\/.+\/issues\/new/,
        );
        await expect(copy).resolves.toEqual({ ok: true });
      } finally {
        electron.clipboardWrite = null;
      }
    });

    it('answers ok: false when the clipboard write is refused', async () => {
      electron.clipboardError = new Error('clipboard busy');
      try {
        await expect(host().copyReport()).resolves.toEqual({
          ok: false,
          error: 'clipboard busy',
        });
      } finally {
        electron.clipboardError = null;
      }
    });

    it('subscribes crash hooks to the process and the app', () => {
      electron.calls.length = 0;
      const h = host();
      const listener = vi.fn();
      h.onProcess('devbar-test-event', listener);
      process.emit('devbar-test-event' as 'exit', 0);
      process.removeListener('devbar-test-event', listener);
      expect(listener).toHaveBeenCalledTimes(1);
      h.onApp('child-process-gone', () => undefined);
      expect(electron.calls).toEqual(['app.on:child-process-gone']);
    });
  });
});
