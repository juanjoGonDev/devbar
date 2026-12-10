import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { isEntrypoint } from './lib/script-runtime.ts';

const SUPPORTED_ARCHITECTURES = new Set(['arm64', 'x64'] as const);
type Architecture = 'arm64' | 'x64';

/**
 * Paths kept out of the shipped app. The second pattern drops
 * `build/{src,renderer}/dev` — the development-only simulation panel and its
 * IPC handlers, which must never reach a packaged build.
 */
/** Paths that never belong in a shipped app. `.claude` holds agent
 *  worktrees — full checkouts that would add gigabytes to a local build. */
const ALWAYS_IGNORED =
  /^\/(?:dist|tests|\.agents|\.claude|\.github|src|renderer|scripts|tsconfig(?:\.[^.]+)?\.json|eslint\.config\.ts|vitest\.config\.ts|knip\.json|\.dependency-cruiser\.json)(?:$|\/)/;
/** The development-only simulation panel and its IPC handlers. */
const DEV_PANEL = /^\/build\/(?:src|renderer)\/dev(?:$|\/)/;
/** The bundled emoji webfont: Linux-only (renderer/emoji.css), and macOS
 *  already carries Apple Color Emoji. Only that file: the Lucide icon font
 *  beside it ships on every platform. */
const EMOJI_FONT = /^\/build\/assets\/fonts\/NotoColorEmoji\.woff2$/;

export const PACKAGE_IGNORE: readonly RegExp[] = [
  ALWAYS_IGNORED,
  DEV_PANEL,
  EMOJI_FONT,
];

/**
 * Same list, minus the dev panel — for `DEVBAR_DEV_PANEL=1`, which packages an
 * app that keeps the simulation panel. That is the only way to exercise things
 * you cannot trigger on demand (a pending update, a notification CTA that has
 * to open a particular pane) in a REAL installed bundle, where notifications
 * and the updater actually work. A normal build never includes it.
 */
export const PACKAGE_IGNORE_WITH_DEV: readonly RegExp[] = [
  ALWAYS_IGNORED,
  EMOJI_FONT,
];

export function packageIgnoreFor(includeDevPanel: boolean): readonly RegExp[] {
  return includeDevPanel ? PACKAGE_IGNORE_WITH_DEV : PACKAGE_IGNORE;
}

/**
 * Just enough of `@electron/packager`'s signature to be injectable: tests
 * must exercise the option shape without building a real .app (a packager
 * run downloads Electron and signs a bundle). The CLI keeps the real one.
 */
export type PackagerRun = (
  options: Parameters<typeof packager>[0],
) => Promise<unknown>;

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  runPackager: PackagerRun = packager,
): Promise<void> {
  const [architectureValue, outputDirectory] = argv;
  if (!SUPPORTED_ARCHITECTURES.has(architectureValue as Architecture)) {
    throw new Error(
      `Unsupported macOS architecture: ${architectureValue || '<missing>'}`,
    );
  }
  if (!outputDirectory) throw new Error('Output directory is required.');
  const architecture = architectureValue as Architecture;
  const rootDirectory = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
  );
  await runPackager({
    dir: rootDirectory,
    name: 'DevBar',
    platform: 'darwin',
    arch: architecture,
    /*
     * Our own reverse-DNS id. Left unset, packager defaults to
     * `com.electron.devbar` — Electron's namespace, not ours, which no shipped
     * app should be squatting in.
     *
     * It also unsticks notifications. macOS records the notification
     * authorisation per bundle id and never asks twice; `com.electron.devbar`
     * accumulated a decision back when the bundle was signed as "Electron" and
     * every notification was rejected. From then on the system accepted each
     * one and drew none, with no prompt and no error to notice. A fresh id gets
     * a fresh prompt.
     *
     * Safe to change: `app.getPath('userData')` keys off the app NAME, so
     * ~/Library/Application Support/DevBar and every setting in it stay put.
     */
    appBundleId: 'io.github.juanjogondev.devbar',
    out: path.resolve(outputDirectory),
    overwrite: true,
    asar: {
      unpack: '**/{.**,**}/**/*.node',
      unpackDir: 'node_modules/node-pty',
    },
    ignore: [...packageIgnoreFor(process.env.DEVBAR_DEV_PANEL === '1')],
    // The icon has to be set here rather than patched into Info.plist
    // afterwards: any edit to the plist invalidates the signature applied
    // below, and re-signing by hand is what broke the helpers before.
    icon: path.join(rootDirectory, 'assets', 'icon.icns'),
    // Ad-hoc signing (`-`), no certificate and no Apple account. Delegated to
    // @electron/osx-sign, which walks the bundle inside-out and gives each
    // nested helper and framework ITS OWN identifier. A blunt
    // `codesign --deep --identifier <app-id>` stamps the parent's identifier
    // onto every helper instead, leaving each one's signature disagreeing with
    // its own CFBundleIdentifier.
    // `identityValidation: false` is what actually makes `-` mean AD-HOC.
    // Without it osx-sign treats `-` as a search string, finds some unrelated
    // personal certificate in the keychain and fails with "this identity
    // cannot be used for signing code".
    //
    // Hardened Runtime must be OFF here. It defaults to on because it is a
    // prerequisite for notarization, but it also turns on library validation,
    // which requires every loaded library to share the signer's Team ID. An
    // ad-hoc signature has no Team ID, so the app dies at launch with
    // "Library not loaded: @rpath/Electron Framework.framework/Electron
    // Framework". Notarization is not on the table without a Developer ID
    // anyway, so nothing is lost by dropping it.
    osxSign: {
      identity: '-',
      identityValidation: false,
      optionsForFile: () => ({ hardenedRuntime: false }),
    },
  });
}

// Entrypoint guard via the shared helper: both sides are realpath-resolved
// there, so a checkout reached through a symlink still packages instead of
// exiting 0 having done nothing. The raw
// `import.meta.url === pathToFileURL(process.argv[1]).href` comparison this
// replaces was FALSE in that case.
if (isEntrypoint(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
