import type { McpSettings } from '../../domain-types.js';
import type {
  McpAuditEntry,
  McpAuditPage,
  McpAuditPageQuery,
  McpAuditRetention,
  McpAuditSelection,
  McpAuditSelectionInfo,
  McpAuditUndoResult,
  McpClientPatch,
  McpConfirmAnswer,
  McpConfirmRequest,
  McpConnectCommands,
  McpMutationResult,
  McpScopeKey,
  McpScopes,
  McpState,
  TemporaryMark,
} from '../../ipc-contract/mcp-api.js';
import type { SimpleResult } from '../../ipc-contract/simple-result.js';
import { errorMessage } from '../ipc-validators.js';
import type { AuditLog } from './audit-log.js';
import type { ClientStore, ClientStoreResult } from './client-store.js';
import type { ConfirmDesk } from './confirm-desk.js';
import type { TemporaryItems } from './temporary-items.js';

/**
 * Settings › MCP as main sees it: the switch, the client list, the audit log,
 * the pending confirmations and undo. This is the surface the `mcp:*` IPC
 * handlers call (src/main/ipc/mcp-ipc.ts); the server that assistants talk to
 * shares the same client store, audit log and confirmation desk, so a change
 * made here reaches every live session at once.
 */

/** The local endpoint assistants connect through. */
export interface McpEndpoint {
  /** Rejects, with the reason, when it cannot listen. */
  start(): Promise<void>;
  stop(): Promise<void>;
  listening(): boolean;
  /** What assistants created as temporary, and when it goes: it lives
   *  alongside the endpoint, listening or not. */
  temporary: Pick<TemporaryItems, 'list' | 'launch' | 'quit'>;
}

export interface McpControlDeps {
  settings: {
    get(): McpSettings;
    save(next: McpSettings): void;
  };
  clients: ClientStore;
  audit: AuditLog;
  /** The tool catalog: which family each tool the log names belongs to. */
  tools: readonly { name: string; scope: McpScopeKey }[];
  desk: ConfirmDesk;
  endpoint: McpEndpoint;
  connectCommand(): McpConnectCommands;
  /** Puts back what the change behind this audit entry replaced. */
  restore(entry: McpAuditEntry): Promise<SimpleResult>;
  /** The state changed: push it to the windows. */
  changed(state: McpState): void;
}

export interface McpControl {
  state(): McpState;
  /** What assistants created as temporary, for the windows to mark. */
  temporary(): TemporaryMark[];
  /** A switch-on during the boot's sweep opens the endpoint once it is done. */
  setEnabled(enabled: boolean): Promise<McpState>;
  /** Boot, once: removes what a previous run left temporary, then brings
   *  the endpoint up when the switch is on, unless DevBar quits by then. */
  startIfEnabled(): Promise<void>;
  /** Quit: closes the endpoint, cancels what was waiting and removes what
   *  was temporary until DevBar closes. */
  shutdown(): Promise<void>;
  approve(id: string, scopes?: Partial<McpScopes>): McpMutationResult;
  reject(id: string): McpMutationResult;
  update(id: string, patch: McpClientPatch): McpMutationResult;
  revoke(id: string): McpMutationResult;
  forget(id: string): McpMutationResult;
  queryAudit(query: McpAuditPageQuery): McpAuditPage;
  undo(undoToken: string): Promise<SimpleResult>;
  auditSelectionInfo(
    selection: McpAuditSelection,
    view?: McpAuditPageQuery,
  ): McpAuditSelectionInfo;
  deleteAudit(selection: McpAuditSelection): { deleted: number };
  /** Undoes the selection's changes newest first; one failing skips on. */
  undoMany(selection: McpAuditSelection): Promise<McpAuditUndoResult>;
  /** Saves «Borrado automático» and prunes what is already older. */
  setAuditRetention(days: number): McpAuditRetention;
  answerConfirm(id: string, answer: McpConfirmAnswer): SimpleResult;
  listConfirms(): McpConfirmRequest[];
}

const UNDO_GONE = 'Ese cambio ya no se puede deshacer';
/** The distinct reasons a bulk undo reports, at most. */
const MAX_UNDO_ERRORS = 5;

export function createMcpControl(deps: McpControlDeps): McpControl {
  let error: string | null = null;
  /** DevBar is quitting: nothing opens the endpoint again, not even a boot
   *  whose sweep was still running, nor a switch-on that lands meanwhile. */
  let closing = false;
  /** The boot's sweep of what a previous run left temporary, once begun. */
  let launched: Promise<void> | null = null;

  const state = (): McpState => ({
    settings: deps.settings.get(),
    clients: deps.clients.list(),
    connectCommand: deps.connectCommand(),
    listening: deps.endpoint.listening(),
    error,
  });
  const push = (): McpState => {
    const current = state();
    deps.changed(current);
    return current;
  };
  deps.clients.onChange(() => push());

  /**
   * Switch-ons and switch-offs run one after another, in the order asked:
   * each sees the endpoint the previous one left. Two starts at once would
   * open two servers, and a stop racing a start would leave one running.
   */
  let lifecycle: Promise<void> = Promise.resolve();
  const queued = (step: () => Promise<void>): Promise<void> => {
    const run = lifecycle.then(step);
    lifecycle = run.catch(() => undefined);
    return run;
  };
  const start = (): Promise<void> =>
    queued(async () => {
      // Not before the boot's sweep is done: it could remove what a client
      // creates meanwhile. The sweep never waits for this queue.
      await launched;
      // Already serving: starting again would open a second server.
      if (closing || deps.endpoint.listening()) return;
      try {
        await deps.endpoint.start();
        error = null;
      } catch (failure) {
        error = `No se pudo abrir el servidor MCP: ${errorMessage(failure)}`;
      }
    });
  const stop = (): Promise<void> =>
    queued(async () => {
      deps.desk.cancelAll();
      await deps.endpoint.stop();
      error = null;
    });
  const mutation = (result: ClientStoreResult): McpMutationResult =>
    result.ok ? { ok: true, state: state() } : result;

  /** Restores one entry's change and retires its token once it worked. */
  const undoEntry = async (entry: McpAuditEntry): Promise<SimpleResult> => {
    let result: SimpleResult;
    try {
      result = await deps.restore(entry);
    } catch (failure) {
      result = { ok: false, error: errorMessage(failure) };
    }
    if (result.ok) deps.audit.update(entry.id, { undoToken: undefined });
    return result;
  };

  return {
    state,
    temporary: () => deps.endpoint.temporary.list(),
    setEnabled: async (enabled) => {
      deps.settings.save({ ...deps.settings.get(), enabled });
      if (enabled) await start();
      else await stop();
      return push();
    },
    startIfEnabled: async () => {
      // MCP on or off: what assistants made temporary still goes.
      launched ??= deps.endpoint.temporary.launch();
      await launched;
      if (!deps.settings.get().enabled) return;
      await start();
      push();
    },
    shutdown: async () => {
      closing = true;
      deps.clients.flush();
      await Promise.all([stop(), deps.endpoint.temporary.quit()]);
    },
    approve: (id, scopes) => mutation(deps.clients.approve(id, scopes)),
    reject: (id) => mutation(deps.clients.reject(id)),
    update: (id, patch) => mutation(deps.clients.update(id, patch)),
    revoke: (id) => mutation(deps.clients.revoke(id)),
    forget: (id) => mutation(deps.clients.forget(id)),
    queryAudit: (query) =>
      deps.audit.query(query, {
        clients: deps.clients.list(),
        tools: deps.tools,
      }),
    undo: async (undoToken) => {
      const entry = deps.audit.byUndoToken(undoToken);
      if (!entry) return { ok: false, error: UNDO_GONE };
      return undoEntry(entry);
    },
    auditSelectionInfo: (selection, view) =>
      deps.audit.selectionInfo(selection, view),
    deleteAudit: (selection) => ({ deleted: deps.audit.remove(selection) }),
    undoMany: async (selection) => {
      let undone = 0;
      let failed = 0;
      const errors = new Set<string>();
      for (const entry of deps.audit.undoableIn(selection)) {
        const result = await undoEntry(entry);
        if (result.ok) undone++;
        else {
          failed++;
          if (errors.size < MAX_UNDO_ERRORS)
            errors.add(result.error ?? UNDO_GONE);
        }
      }
      return errors.size > 0
        ? { undone, failed, errors: [...errors] }
        : { undone, failed };
    },
    setAuditRetention: (days) => {
      deps.settings.save({ ...deps.settings.get(), auditRetentionDays: days });
      const deleted = deps.audit.prune();
      push();
      return { days: deps.settings.get().auditRetentionDays, deleted };
    },
    answerConfirm: (id, answer) => deps.desk.answer(id, answer),
    listConfirms: () => deps.desk.pending(),
  };
}
