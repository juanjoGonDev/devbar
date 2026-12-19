/**
 * Development build — the Node port of the old scripts/build.sh (which only
 * worked where a real bash exists; on Windows `bash` is often a POSIX sh
 * without `pipefail` and the script died on `set -euo pipefail`).
 *
 * Renderer first: both projects emit src/ipc-contract and src/domain-types
 * into build/src, and the main process must load the NodeNext (node project)
 * emit, so the node compile runs last and wins. The renderer never loads
 * those files at runtime (type-only imports).
 *
 * tsc runs through node directly (node_modules/typescript/bin/tsc) so no
 * shell or .bin shim resolution is involved — identical output on Windows,
 * macOS and Linux. It is handed `cwd: root` rather than the process being
 * chdir'd into it: the relative `-p tsconfig.*.json` resolves the same way,
 * without a build script mutating the cwd of whatever started it.
 *
 * The phone page of «Control remoto» is the one renderer that is not run
 * from tsc's per-module emit: it is served to LAN browsers as ONE esbuild
 * bundle (its @noble crypto included), built over tsc's remote.js, and the
 * per-module copies tsc left beside it are removed — the server never hands
 * them out, so they would only be dead weight in every package.
 *
 * The expensive steps (tsc, esbuild) are injected so the copy/clean
 * choreography around them — what is wiped, what order the projects compile
 * in, which renderer files ship — is testable without a real compile.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { isEntrypoint } from './lib/script-runtime.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface BuildDeps {
  /** Compile one tsconfig project, resolved against the build root. */
  compile: (project: string) => void;
  /** Bundle the preload entry point into a single CommonJS file. */
  bundlePreload: (entry: string, outfile: string) => Promise<void>;
  /** Bundle the phone page into a single browser ES module. */
  bundleRemote: (entry: string, outfile: string) => Promise<void>;
  /** Bundle the logs window's terminal host, xterm.js included. */
  bundleTerminal: (entry: string, outfile: string) => Promise<void>;
}

/** The real toolchain: the repo's own tsc and esbuild. */
export function defaultBuildDeps(root: string): BuildDeps {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  return {
    compile: (project) => {
      execFileSync(process.execPath, [tsc, '-p', project], {
        stdio: 'inherit',
        cwd: root,
      });
    },
    bundlePreload: async (entry, outfile) => {
      await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        // Electron is provided by the runtime, not by the bundle.
        external: ['electron'],
        outfile,
      });
    },
    bundleRemote: async (entry, outfile) => {
      await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        platform: 'browser',
        format: 'esm',
        // Phones a few years old: iOS 14.5 Safari, Chrome/Firefox 90. (Not
        // Safari 14.0: esbuild cannot lower a destructuring bug it has.)
        target: ['safari14.1', 'chrome90', 'firefox90'],
        // The @noble licence headers travel with the code they cover.
        legalComments: 'inline',
        outfile,
      });
    },
    bundleTerminal: async (entry, outfile) => {
      await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        platform: 'browser',
        format: 'esm',
        target: 'chrome140',
        legalComments: 'inline',
        outfile,
      });
    },
  };
}

export async function buildApp(
  root: string = ROOT,
  deps: BuildDeps = defaultBuildDeps(root),
): Promise<void> {
  fs.rmSync(path.join(root, 'build'), { recursive: true, force: true });

  deps.compile('tsconfig.renderer.json');
  deps.compile('tsconfig.node.json');

  await deps.bundlePreload(
    path.join(root, 'src', 'preload.ts'),
    path.join(root, 'build', 'src', 'preload.cjs'),
  );

  const rendererOut = path.join(root, 'build', 'renderer');
  fs.mkdirSync(rendererOut, { recursive: true });
  await deps.bundleRemote(
    path.join(root, 'renderer', 'remote.ts'),
    path.join(rendererOut, 'remote.js'),
  );
  fs.rmSync(path.join(rendererOut, 'remote'), { recursive: true, force: true });
  fs.rmSync(path.join(rendererOut, 'remote.js.map'), { force: true });
  await deps.bundleTerminal(
    path.join(root, 'renderer', 'terminal', 'xterm-host.ts'),
    path.join(rendererOut, 'terminal', 'xterm-host.js'),
  );
  fs.rmSync(path.join(rendererOut, 'terminal', 'xterm-host.js.map'), {
    force: true,
  });

  fs.mkdirSync(rendererOut, { recursive: true });
  for (const name of fs.readdirSync(path.join(root, 'renderer'))) {
    // Only the assets the window loads as-is: the renderer's .ts sources are
    // the tsc emit's job, and copying them would ship source into the build.
    // The phone page also needs its web manifest and home-screen icons.
    if (/\.(html|css|webmanifest|png)$/.test(name)) {
      fs.copyFileSync(
        path.join(root, 'renderer', name),
        path.join(rendererOut, name),
      );
    }
  }
  fs.cpSync(path.join(root, 'assets'), path.join(root, 'build', 'assets'), {
    recursive: true,
  });

  copyPinnedAsset(
    path.join(root, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'),
    path.join(rendererOut, 'xterm.css'),
    'xterm.js stylesheet missing from node_modules — run `pnpm install` ' +
      'before building. The logs terminal is unusable without it.',
  );

  // The icon font, pinned via lucide-static: every control in the UI paints
  // its glyph from it (renderer/icons.css), so EVERY platform ships it —
  // nothing needs to be installed on the host.
  copyPinnedAsset(
    path.join(root, 'node_modules', 'lucide-static', 'font', 'lucide.woff2'),
    path.join(root, 'build', 'assets', 'fonts', 'lucide.woff2'),
    'Lucide icon font missing from node_modules — run `pnpm install` ' +
      'before building. Every package paints its icons with it.',
  );

  // The emoji webfont, pinned via @fontsource/noto-color-emoji. Systems
  // without any color-emoji font (Raspberry Pi OS among them) render every
  // emoji — in service log output, group names — as tofu; renderer/emoji.css
  // serves this file as a last-resort family, and the LINUX packages alone
  // ship it (package-win-linux.ts excludes the file from the other
  // platforms' file sets).
  copyPinnedAsset(
    path.join(
      root,
      'node_modules',
      '@fontsource',
      'noto-color-emoji',
      'files',
      'noto-color-emoji-emoji-400-normal.woff2',
    ),
    path.join(root, 'build', 'assets', 'fonts', 'NotoColorEmoji.woff2'),
    'Noto Color Emoji missing from node_modules — run `pnpm install` ' +
      'before building. Linux packages bundle it as the emoji fallback.',
  );
}

/**
 * A pinned font missing from a node_modules complete enough to run this
 * build is a broken install: fail loudly instead of shipping an artifact
 * that silently regresses to empty icons or tofu.
 */
function copyPinnedAsset(
  source: string,
  destination: string,
  missing: string,
): void {
  if (!fs.existsSync(source)) throw new Error(missing);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

// Direct execution: node --experimental-strip-types scripts/build.ts
if (isEntrypoint(import.meta.url)) {
  buildApp().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
