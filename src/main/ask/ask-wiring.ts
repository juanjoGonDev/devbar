import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { clampSetting, ASK_TIMEOUT_SECS } from '../../mcp-prompt-settings.js';
import { loadShellPath, windowsTool } from '../../path-helper.js';
import type { ResolvedTarget } from '../../process/state.js';
import type { SpawnOrigins } from '../../process/spawn-origins.js';
import type { ConfirmQueue } from '../confirm-queue-types.js';
import { createAskCommand, type AskCommand } from './ask-command.js';
import { createAskEndpoint } from './ask-endpoint.js';
import { createAskService } from './ask-service.js';
import { shimFiles } from './ask-shim.js';

export interface AskWiring {
  appHome: string;
  mainDir: string;
  execPath?: string;
  platform?: NodeJS.Platform;
  prompts: Pick<ConfirmQueue, 'ask' | 'cancelPrompt'>;
  askTimeoutSecs(): number | undefined;
  processManager: {
    spawnOrigins: SpawnOrigins;
    resolveTarget(processId: string): ResolvedTarget | null;
  };
  log?: (message: string) => void;
}

export interface AskApp {
  start(): Promise<void>;
  stop(): Promise<void>;
  command?: AskCommand;
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function powershell(script: string, env: Record<string, string>) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      windowsTool('powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, windowsHide: true, timeout: 15_000 },
      (error, stdout) => {
        if (error) reject(new Error(error.message));
        else resolve(stdout);
      },
    );
  });
}

function realCommand(
  platform: NodeJS.Platform,
  binDir: string,
  userHome: string,
): AskCommand {
  return createAskCommand({
    platform,
    userHome,
    binDir,
    loginPath: loadShellPath,
    readFile: readOrNull,
    writeFile: (file, content, mode) =>
      fs.writeFileSync(file, content, { mode }),
    removeFile: (file) => fs.rmSync(file, { force: true }),
    mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
    powershell,
  });
}

const OWNER_ONLY_FILE = 0o600;
const OWNER_ONLY_DIR = 0o700;
const SHIM_MODE = 0o700;

const KIND_LABELS = {
  command: 'comando',
  action: 'acción',
  prescript: 'pre-script',
};

function ownerOnlyDir(dir: string, platform: NodeJS.Platform): void {
  fs.mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR });
  if (platform !== 'win32') fs.chmodSync(dir, OWNER_ONLY_DIR);
}

function describeTarget(resolved: ResolvedTarget | null) {
  if (!resolved) return null;
  return {
    groupId: resolved.group.id,
    groupName: resolved.group.name,
    label: `${KIND_LABELS[resolved.kind]} ${resolved.target.name}`,
  };
}

export function askOptions(
  app: {
    confirms: AskWiring['prompts'];
    configStore: {
      getGlobalSettings(): { mcp: { askDefaultTimeoutSecs?: number } };
    };
    processManager: AskWiring['processManager'];
  },
  appHome: string,
  mainDir: string,
): AskWiring {
  return {
    appHome,
    mainDir,
    prompts: app.confirms,
    askTimeoutSecs: () =>
      app.configStore.getGlobalSettings().mcp.askDefaultTimeoutSecs,
    processManager: app.processManager,
  };
}

export function withAsk<
  T extends { startIfEnabled(): Promise<void>; shutdown(): Promise<void> },
>(control: T, ask: AskApp): T & { askCommand: AskCommand | null } {
  const startIfEnabled = control.startIfEnabled.bind(control);
  const shutdown = control.shutdown.bind(control);
  return Object.assign(control, {
    startIfEnabled: async () => {
      await Promise.all([ask.start(), startIfEnabled()]);
    },
    shutdown: async () => {
      await Promise.all([ask.stop(), shutdown()]);
    },
    askCommand: ask.command ?? null,
  });
}

export function askFor(options: AskWiring): AskApp {
  const wiring = {
    execPath: process.execPath,
    platform: process.platform,
    log: (message: string) => console.warn(message),
    ...options,
  };
  const home = path.join(wiring.appHome, 'ask');
  const binDir = path.join(home, 'bin');
  const newToken = (): string => randomBytes(32).toString('base64url');
  const service = createAskService({
    prompts: wiring.prompts,
    newToken,
    describe: (processId) =>
      describeTarget(wiring.processManager.resolveTarget(processId)),
    defaultSecs: () => clampSetting(wiring.askTimeoutSecs(), ASK_TIMEOUT_SECS),
  });
  const endpoint = createAskEndpoint({
    home,
    platform: wiring.platform,
    service,
    createServer: (onConnection) => net.createServer(onConnection),
    probe: (socketPath) =>
      new Promise((resolve) => {
        const socket = net.connect(socketPath);
        socket.once('connect', () => {
          socket.destroy();
          resolve(true);
        });
        socket.once('error', () => resolve(false));
      }),
    writeToken: (tokenPath, token) =>
      fs.writeFileSync(tokenPath, token, { mode: OWNER_ONLY_FILE }),
    removeSocket: (socketPath) => fs.rmSync(socketPath, { force: true }),
    restrictSocket: (socketPath) => fs.chmodSync(socketPath, OWNER_ONLY_FILE),
    newToken,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  const link = (): void =>
    wiring.processManager.spawnOrigins.setHook((processId, origin) => {
      const run = service.issue(processId, origin);
      return {
        env: {
          DEVBAR_ASK_ENDPOINT: endpoint.socketPath,
          DEVBAR_ASK_TOKEN: run.token,
        },
        pathDir: binDir,
        release: run.release,
      };
    });
  link();

  return {
    command: realCommand(wiring.platform, binDir, os.homedir()),
    start: async () => {
      try {
        ownerOnlyDir(home, wiring.platform);
        fs.mkdirSync(binDir, { recursive: true, mode: OWNER_ONLY_DIR });
        const cliPath = path.join(wiring.mainDir, 'ask', 'cli.js');
        for (const shim of shimFiles(wiring.platform, wiring.execPath, cliPath))
          fs.writeFileSync(path.join(binDir, shim.name), shim.content, {
            mode: SHIM_MODE,
          });
        await endpoint.start();
        link();
      } catch (error) {
        wiring.processManager.spawnOrigins.setHook(null);
        wiring.log(
          `devbar ask: no se pudo abrir el canal de preguntas (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
    stop: async () => {
      wiring.processManager.spawnOrigins.setHook(null);
      await endpoint.stop();
    },
  };
}
