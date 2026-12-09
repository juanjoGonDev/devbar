import https from 'node:https';
import { isReleaseVersion } from './release-version.js';
import type { AvailableUpdate, ReleaseSummary } from './domain-types.js';

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function parseVersion(value: unknown): number[] {
  return String(value ?? '')
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewerVersion(latest: unknown, current: unknown): boolean {
  const a = parseVersion(latest),
    b = parseVersion(current),
    len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0,
      y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Release asset naming, one family per platform. The CI release workflow
 * emits exactly these, so in-app update selection and the release validator
 * both derive from `expectedReleaseArtifactNames`-style suffixes.
 */
export function releaseAssetSuffixes(
  platform: NodeJS.Platform,
  arch: string,
): {
  dmg?: string;
  zip?: string;
  setup?: string;
  appImage?: string;
  deb?: string;
} {
  // DevBar ships for exactly these three platforms (Raspberry Pi = linux).
  // Anything else gets no artifacts at all: selecting the "closest"
  // platform would offer installers the system cannot use.
  if (platform === 'darwin')
    return { dmg: `macos-${arch}.dmg`, zip: `macos-${arch}.zip` };
  if (platform === 'win32')
    return {
      setup: `win-${arch}-setup.exe`,
      zip: `win-${arch}-portable.exe`,
    };
  if (platform === 'linux')
    return {
      appImage: `linux-${arch}.AppImage`,
      deb: `linux-${arch}.deb`,
    };
  return {};
}

export function selectAssetUrl(assets: unknown, suffix: string): string | null {
  // An empty suffix must never match: `endsWith('')` is true for every
  // name, which would hand the FIRST asset of the release to any URL
  // field the current platform does not use (a Linux box would be
  // offered the .dmg as its "setup").
  if (!Array.isArray(assets) || suffix === '') return null;
  for (const candidate of assets) {
    const asset = record(candidate);
    if (
      typeof asset.name === 'string' &&
      asset.name.endsWith(suffix) &&
      typeof asset.browser_download_url === 'string'
    )
      return asset.browser_download_url;
  }
  return null;
}

export interface UpdateCheckOptions {
  owner: string;
  repo: string;
  currentVersion: string;
  arch?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

/**
 * The latest release when it is newer than `currentVersion`, null when it is
 * not. Every failure REJECTS (with a reason fit for the UI): a rate limit, a
 * timeout or an offline host is "the check failed", never "you are up to
 * date".
 */
export function checkForUpdate({
  owner,
  repo,
  currentVersion,
  arch = process.arch,
  platform = process.platform,
  timeoutMs = 8000,
}: UpdateCheckOptions): Promise<AvailableUpdate | null> {
  return new Promise((resolve, reject) => {
    const fail = (reason: string): void => reject(new Error(reason));
    const req = https.get(
      {
        hostname: 'api.github.com',
        path: `/repos/${owner}/${repo}/releases/latest`,
        headers: {
          'User-Agent': 'DevBar-UpdateCheck',
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        // Same protection as httpGetText: a socket failure AFTER the
        // headers (mid-body reset, or a non-200 body drained by resume())
        // emits on the IncomingMessage, not the request — without this
        // handler it would be unhandled and crash the app during an
        // update. A promise settles once, so a later error is harmless.
        res.on('error', (err: Error) => fail(err.message));
        if (res.statusCode !== 200) {
          res.resume();
          fail(`GitHub respondió HTTP ${res.statusCode}`);
          return;
        }
        let data = '';
        res.on('data', (chunk: Buffer | string) => {
          data += chunk.toString();
        });
        res.on('end', () => {
          let raw: unknown;
          try {
            raw = JSON.parse(data);
          } catch {
            fail('respuesta no válida de GitHub');
            return;
          }
          const release = record(raw),
            version = String(release.tag_name ?? '').replace(/^v/, ''),
            suffixes = releaseAssetSuffixes(platform, arch);
          if (version && !isReleaseVersion(version)) {
            console.warn(`[updates] versión de release ignorada: ${version}`);
            resolve(null);
            return;
          }
          resolve(
            version && isNewerVersion(version, currentVersion)
              ? {
                  version,
                  url:
                    typeof release.html_url === 'string'
                      ? release.html_url
                      : '',
                  dmgUrl: selectAssetUrl(release.assets, suffixes.dmg ?? ''),
                  zipUrl: selectAssetUrl(release.assets, suffixes.zip ?? ''),
                  setupUrl: selectAssetUrl(
                    release.assets,
                    suffixes.setup ?? '',
                  ),
                  appImageUrl: selectAssetUrl(
                    release.assets,
                    suffixes.appImage ?? '',
                  ),
                  debUrl: selectAssetUrl(release.assets, suffixes.deb ?? ''),
                }
              : null,
          );
        });
      },
    );
    // The error itself, not a copy of its message: its `code` tells "no
    // network" apart (isOfflineError).
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(
        Object.assign(new Error('tiempo de espera agotado'), {
          code: 'ETIMEDOUT',
        }),
      );
    });
  });
}

/** No network yet, as right after a boot or a wake: not a DevBar fault. A
 *  timeout counts too: a link still coming up stalls instead of failing. */
const OFFLINE_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETDOWN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
]);

/** Whether a `checkForUpdate` rejection means the machine has no network. */
export function isOfflineError(err: unknown): boolean {
  return (
    err instanceof Error &&
    OFFLINE_CODES.has((err as NodeJS.ErrnoException).code ?? '')
  );
}

/**
 * GET a URL (following GitHub's asset redirects) into text, or null on any
 * failure. Used for the SHA256SUMS.txt integrity manifest — the only trust
 * anchor an unsigned-download update has.
 */
function httpGetText(
  url: string,
  timeoutMs = 20000,
  redirects = 5,
): Promise<string | null> {
  return new Promise((resolve) => {
    let remaining = redirects;
    const fetchOnce = (target: string) => {
      const request = https.get(
        target,
        { headers: { 'User-Agent': 'DevBar-Updater' } },
        (res) => {
          // A socket failure AFTER the headers (e.g. mid-body reset, or a
          // failed redirect/non-200 body being drained by resume()) emits
          // on the IncomingMessage, not the request — without a handler at
          // the TOP it would be unhandled and crash the app during an
          // update.
          res.on('error', () => resolve(null));
          const status = res.statusCode;
          const location = res.headers.location;
          if (
            status !== undefined &&
            [301, 302, 303, 307, 308].includes(status) &&
            typeof location === 'string'
          ) {
            res.resume();
            if (remaining <= 0) return resolve(null);
            // A Location header MAY be a relative reference (RFC 7231) —
            // resolve it against the target, and stay on https: the
            // updater must never follow a redirect to another protocol.
            let next: URL;
            try {
              next = new URL(location, target);
            } catch {
              return resolve(null);
            }
            if (next.protocol !== 'https:') return resolve(null);
            remaining -= 1;
            return fetchOnce(next.href);
          }
          if (status !== 200) {
            res.resume();
            return resolve(null);
          }
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            data += chunk;
          });
          res.on('end', () => resolve(data));
        },
      );
      request.on('error', () => resolve(null));
      request.setTimeout(timeoutMs, () => {
        request.destroy();
        resolve(null);
      });
    };
    fetchOnce(url);
  });
}

/**
 * `name → sha256` for the release that carries `version`. Returns null when
 * the release or its manifest cannot be fetched.
 */
export async function fetchReleaseSha256(
  owner: string,
  repo: string,
  version: string,
): Promise<Map<string, string> | null> {
  const text = await httpGetText(
    `https://github.com/${owner}/${repo}/releases/download/v${version}/SHA256SUMS.txt`,
  );
  if (text === null) return null;
  const entries = new Map<string, string>();
  for (const line of text.split(/[\r\n]+/)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (match?.[1] && match[2]) entries.set(match[2], match[1]);
  }
  return entries.size > 0 ? entries : null;
}

export function parseReleases(value: unknown, limit = 5): ReleaseSummary[] {
  return Array.isArray(value)
    ? value
        .filter((candidate) => record(candidate).draft !== true)
        .slice(0, limit)
        .map((candidate) => {
          const release = record(candidate);
          return {
            version: String(release.tag_name ?? '').replace(/^v/, ''),
            name: typeof release.name === 'string' ? release.name : '',
            body: typeof release.body === 'string' ? release.body : '',
            url: typeof release.html_url === 'string' ? release.html_url : '',
            publishedAt:
              typeof release.published_at === 'string'
                ? release.published_at
                : '',
            prerelease: Boolean(release.prerelease),
          };
        })
    : [];
}

export function fetchReleases({
  owner,
  repo,
  limit = 5,
  timeoutMs = 8000,
}: {
  owner: string;
  repo: string;
  limit?: number;
  timeoutMs?: number;
}): Promise<ReleaseSummary[]> {
  return new Promise((resolve) => {
    const req = https.get(
      {
        hostname: 'api.github.com',
        path: `/repos/${owner}/${repo}/releases?per_page=${limit}`,
        headers: {
          'User-Agent': 'DevBar-UpdateCheck',
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        // A mid-body failure (ECONNRESET/timeout) emits 'error' on the
        // RESPONSE, not on req — without a listener it would be an
        // unhandled 'error' event that crashes the main process.
        res.on('error', () => resolve([]));
        if (res.statusCode !== 200) {
          res.resume();
          resolve([]);
          return;
        }
        let data = '';
        res.on('data', (chunk: Buffer | string) => {
          data += chunk.toString();
        });
        res.on('end', () => {
          try {
            // The API call asked for `limit` entries (per_page) — the
            // parse must honor the same limit, not its own default of 5.
            resolve(parseReleases(JSON.parse(data) as unknown, limit));
          } catch {
            resolve([]);
          }
        });
      },
    );
    req.on('error', () => resolve([]));
    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
  });
}
