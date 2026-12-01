import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isLinux, isMac, isWin } from './platform.js';
import {
  bundlePathFromExecutable,
  canInstallInPlace as macCanInstallInPlace,
  extractUpdate,
  spawnSwap as macSpawnSwap,
} from './self-update-macos.js';
import {
  appImagePathFromExecutable,
  canInstallInPlace as linuxCanInstallInPlace,
  stageAppImage,
  spawnSwap as linuxSpawnSwap,
} from './self-update-linux.js';
import {
  isInstalledExe,
  isUnderProgramFiles,
  isUnderTempDir,
  portableContainerPath,
  stageWindowsArtifact,
  spawnSwapBat,
  spawnInstallerBat,
} from './self-update-windows.js';
import type { AvailableUpdate, StagedUpdate } from './domain-types.js';

/**
 * Platform facade for the in-app updater. Each platform has its own install
 * shape, so its own artifact and swap mechanism:
 *
 * - macOS:  release .zip → unpacked .app, swapped over the installed bundle.
 * - Linux:  .AppImage file renamed into place (.deb installs are NOT
 *           updatable in place — they use the assisted download flow).
 * - Windows: installed (NSIS per-user) → run the new installer after quit;
 *           portable (any folder) → folder swap; Program Files install →
 *           assisted flow only (needs elevation the app must not request).
 */

export {
  bundlePathFromExecutable,
  extractUpdate,
  buildSwapScript as buildMacSwapScript,
} from './self-update-macos.js';
export {
  appImagePathFromExecutable,
  buildSwapScript as buildLinuxSwapScript,
  looksLikeAppImage,
} from './self-update-linux.js';
export {
  buildSwapBat,
  buildInstallerBat,
  isInstalledExe,
  isPortableContainer,
  isUnderTempDir,
} from './self-update-windows.js';

type StagedKind = 'macBundle' | 'appImage' | 'winInstaller' | 'winPortable';

/**
 * The installed app we would replace, or null when that is not our shape.
 *
 * Reads `process.execPath` / `process.defaultApp` (the standard Electron
 * unpackaged detection) rather than `app`, so this module stays testable
 * without the electron binary.
 *
 * Windows portable twist: a running portable app executes the payload the
 * NSIS stub extracted into a temp folder, so `process.execPath` is an
 * ephemeral copy, not the file the user keeps. `portableContainerPath`
 * resolves the stub (the parent process) so an in-place swap replaces the
 * REAL portable file and survives the next launch.
 */
export function installedAppPath(): string | null {
  if (process.defaultApp) return null; // dev run out of node_modules/electron
  if (isMac) return bundlePathFromExecutable(process.execPath);
  if (isLinux) return appImagePathFromExecutable(process.execPath);
  if (isWin)
    return winInstalledAppPath(
      process.execPath,
      portableContainerPath(process.execPath),
    );
  return process.execPath;
}

/**
 * Windows: the file the in-place swap would replace. `container` is the
 * portable stub resolved from the running temp payload (see
 * portableContainerPath); it always wins when known. When it could NOT be
 * established (parent gone, CIM query failed, parent not recognized) and
 * the execPath is still a temp-dir payload, there is NO safe target: a
 * swap would replace an EPHEMERAL extraction copy that dies with the temp
 * dir while the user's real portable file silently keeps the old version.
 * Non-temp execPaths (NSIS per-user, Program Files, any other folder) fall
 * back to the execPath itself.
 */
export function winInstalledAppPath(
  execPath: string,
  container: string | null,
): string | null {
  if (container) return container;
  if (isUnderTempDir(execPath)) return null;
  return execPath;
}

type WindowsUpdateMode = 'nsis' | 'portable' | 'assisted';

export function windowsUpdateMode(
  installed: string,
  localAppData: string = process.env.LOCALAPPDATA ?? '',
): WindowsUpdateMode {
  if (isInstalledExe(installed, localAppData)) return 'nsis';
  // Containment at ANY depth, not a fixed "two levels up" basename compare:
  // that only ever saw the root for one particular depth, so
  // `C:\Program Files\Tools\DevBar\DevBar.exe` (and a direct child of the
  // root) were classified 'portable' and `canInstallInPlace` then offered an
  // in-place swap of an elevation-requiring location. Shared with
  // `isPortableContainer`, which had the same bug.
  if (isUnderProgramFiles(installed)) return 'assisted';
  return 'portable';
}

/** Whether an in-place update is possible for this installed path. */
export function canInstallInPlace(
  installed: string | null,
): installed is string {
  if (!installed) return false;
  if (isMac) return macCanInstallInPlace(installed);
  if (isLinux) return linuxCanInstallInPlace(installed);
  // Never treat an unsupported platform as a Windows install: the fallback
  // would select a Windows artifact and .bat update logic the system
  // cannot run.
  if (!isWin) return false;
  return windowsUpdateMode(installed) !== 'assisted';
}

function assetBasename(url: string): string {
  return path.posix.basename(new URL(url).pathname);
}

/**
 * The artifact an in-place update must download for this platform + install
 * shape, or null when only the assisted flow applies.
 */
export function stageableAsset(
  update: AvailableUpdate,
  installed: string | null,
): { url: string; fileName: string; kind: StagedKind } | null {
  if (!installed || !canInstallInPlace(installed)) return null;
  if (isMac) {
    if (!update.zipUrl) return null;
    return {
      url: update.zipUrl,
      fileName: assetBasename(update.zipUrl),
      kind: 'macBundle',
    };
  }
  if (isLinux) {
    if (!update.appImageUrl) return null;
    return {
      url: update.appImageUrl,
      fileName: assetBasename(update.appImageUrl),
      kind: 'appImage',
    };
  }
  // Unsupported platform: canInstallInPlace already returned false, but
  // guard here too so a future caller cannot reach the Windows paths.
  if (!isWin) return null;
  const mode = windowsUpdateMode(installed);
  if (mode === 'nsis' && update.setupUrl)
    return {
      url: update.setupUrl,
      fileName: assetBasename(update.setupUrl),
      kind: 'winInstaller',
    };
  if (mode === 'portable' && update.zipUrl)
    return {
      url: update.zipUrl,
      fileName: assetBasename(update.zipUrl),
      kind: 'winPortable',
    };
  return null;
}

/**
 * Verify a downloaded file against the release's SHA256SUMS.txt entry — the
 * integrity seal for every unsigned-download path (macOS adds a codesign
 * check on top of this).
 */
export async function verifySha256(
  filePath: string,
  expectedHex: string | undefined,
): Promise<boolean> {
  if (!expectedHex) return false;
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex').toLowerCase() === expectedHex.toLowerCase();
}

/**
 * Place a downloaded (and hash-verified) artifact into the per-version
 * staging dir and hand back the staged update.
 */
export async function stageDownloadedArtifact({
  filePath,
  destDir,
  version,
  kind,
  digest,
}: {
  filePath: string;
  destDir: string;
  version: string;
  kind: StagedKind;
  /** Its verified SHA-256: lets Windows reuse an identical staged copy. */
  digest?: string | undefined;
}): Promise<StagedUpdate> {
  switch (kind) {
    case 'macBundle':
      return extractUpdate({ zipPath: filePath, destDir, version });
    case 'appImage':
      return {
        version,
        appPath: stageAppImage({
          filePath,
          destDir,
          fileName: path.basename(filePath),
        }),
      };
    case 'winInstaller':
      return {
        version,
        appPath: await stageWindowsArtifact({
          filePath,
          destDir,
          fileName: path.basename(filePath),
          digest,
        }),
      };
    case 'winPortable':
      return {
        version,
        appPath: await stageWindowsArtifact({
          filePath,
          destDir,
          fileName: path.basename(filePath),
          digest,
        }),
      };
  }
}

/**
 * Spawn the detached process that performs the swap/install. The caller quits
 * right after; the child waits for the pid to die before touching anything.
 *
 * `relaunchArgs` and `markerPath` are CI conveniences (both optional, and
 * null in production): the swap relaunch receives the given arguments and
 * writes a success marker when it has finished.
 */
export function spawnSwap({
  staged,
  target,
  scriptDir,
  pid,
  relaunchArgs,
  markerPath,
}: {
  staged: StagedUpdate;
  target: string;
  scriptDir: string;
  pid: number;
  relaunchArgs?: string[] | null | undefined;
  markerPath?: string | null | undefined;
}): void {
  fs.mkdirSync(scriptDir, { recursive: true });
  if (isMac) {
    macSpawnSwap({
      scriptPath: path.join(scriptDir, 'swap.sh'),
      pid,
      target,
      staged: staged.appPath,
      relaunchArgs,
      markerPath,
    });
    return;
  }
  if (isLinux) {
    linuxSpawnSwap({
      scriptPath: path.join(scriptDir, 'swap.sh'),
      pid,
      target,
      staged: staged.appPath,
      relaunchArgs,
      markerPath,
    });
    return;
  }
  // Defense in depth: stageableAsset is null on unsupported platforms, so
  // this is unreachable in the normal flow — but never fall through into
  // Windows swap orchestration (it would write a .bat and taskkill calls
  // on a host that is not Windows).
  if (!isWin) {
    throw new Error(`in-place update is not supported on ${process.platform}`);
  }
  const mode = windowsUpdateMode(target);
  if (mode === 'nsis') {
    // The bat waits for our exit first: the installer replacing a locked exe
    // is the most common way an update would "half-resolve" on Windows. It
    // also owns the relaunch (the installer's own "run after finish" does not
    // fire in this hidden detached context), with the same args/marker
    // conventions as the swap paths.
    spawnInstallerBat({
      scriptPath: path.join(scriptDir, 'install.bat'),
      pid,
      version: staged.version,
      installer: staged.appPath,
      target,
      relaunchArgs,
      markerPath,
    });
  } else {
    // Portable = a single self-extracting exe: plain file swap.
    spawnSwapBat({
      scriptPath: path.join(scriptDir, 'swap.bat'),
      pid,
      version: staged.version,
      target,
      staged: staged.appPath,
      relaunchArgs,
      markerPath,
    });
  }
}
