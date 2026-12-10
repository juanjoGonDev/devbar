import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { buildSilencePattern } from './silence-pattern.js';
import type { DevBarApi } from './ipc-contract.js';

function subscribe<T>(
  channel: string,
  callback: (payload: T) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void =>
    callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}
const api: DevBarApi = {
  listGroups: () => ipcRenderer.invoke('groups:list'),
  getGroupStates: () => ipcRenderer.invoke('groups:states'),
  saveGroup: (data) => ipcRenderer.invoke('groups:save', data),
  deleteGroup: (groupId) => ipcRenderer.invoke('groups:delete', groupId),
  reorderGroups: (groupIds) => ipcRenderer.invoke('groups:reorder', groupIds),
  saveCommand: (groupId, commandData) =>
    ipcRenderer.invoke('commands:save', { groupId, commandData }),
  deleteCommand: (groupId, commandId) =>
    ipcRenderer.invoke('commands:delete', { groupId, commandId }),
  reorderCommands: (groupId, commandIds) =>
    ipcRenderer.invoke('commands:reorder', { groupId, commandIds }),
  setCommandAutoStart: (groupId, commandId, enabled) =>
    ipcRenderer.invoke('commands:setAutoStart', {
      groupId,
      commandId,
      enabled,
    }),
  saveAction: (groupId, actionData) =>
    ipcRenderer.invoke('actions:save', { groupId, actionData }),
  deleteAction: (groupId, actionId) =>
    ipcRenderer.invoke('actions:delete', { groupId, actionId }),
  reorderActions: (groupId, actionIds) =>
    ipcRenderer.invoke('actions:reorder', { groupId, actionIds }),
  runAction: (groupId, actionId) =>
    ipcRenderer.invoke('actions:run', { groupId, actionId }),
  startProcess: (processId) => ipcRenderer.invoke('process:start', processId),
  stopProcess: (processId) => ipcRenderer.invoke('process:stop', processId),
  openPort: (groupId, commandId, port) =>
    ipcRenderer.invoke('ports:open', { groupId, commandId, port }),
  listBranches: (groupId) => ipcRenderer.invoke('git:listBranches', groupId),
  currentBranch: (groupId) => ipcRenderer.invoke('git:currentBranch', groupId),
  switchBranch: (groupId, branch) =>
    ipcRenderer.invoke('git:switchBranch', { groupId, branch }),
  addSilencePattern: (groupId, commandId, level, pattern) =>
    ipcRenderer.invoke('silence:add', { groupId, commandId, level, pattern }),
  removeSilencePattern: (groupId, commandId, level, pattern) =>
    ipcRenderer.invoke('silence:remove', {
      groupId,
      commandId,
      level,
      pattern,
    }),
  setCommandSilence: (groupId, commandId, level, enabled) =>
    ipcRenderer.invoke('silence:setCommand', {
      groupId,
      commandId,
      level,
      enabled,
    }),
  setGroupSilence: (groupId, level, enabled) =>
    ipcRenderer.invoke('silence:setGroup', { groupId, level, enabled }),
  getLogs: (processId) => ipcRenderer.invoke('logs:get', processId),
  getMergedLogs: (groupId) => ipcRenderer.invoke('logs:getMerged', groupId),
  getMergedSources: (groupId) =>
    ipcRenderer.invoke('logs:getMergedSources', groupId),
  clearLogs: (processId) => ipcRenderer.invoke('logs:clear', processId),
  getTerminal: (processId) =>
    ipcRenderer.invoke('terminal:snapshot', processId),
  writeTerminal: (processId, data) =>
    ipcRenderer.invoke('terminal:write', processId, data),
  resizeTerminal: (processId, cols, rows) =>
    ipcRenderer.invoke('terminal:resize', processId, cols, rows),
  openTerminalLink: (url) => ipcRenderer.invoke('terminal:openLink', url),
  listLogs: () => ipcRenderer.invoke('logs:list'),
  isDev: () => ipcRenderer.invoke('app:isDev'),
  // Thin invokers; the simulation logic lives in src/dev, which packaged
  // builds do not ship, so these reject there.
  dev: {
    simulateUpdate: (version) =>
      ipcRenderer.invoke('dev:simulateUpdate', { version }),
    simulateRealUpdate: () => ipcRenderer.invoke('dev:simulateRealUpdate'),
    simulateInstallPrompt: () =>
      ipcRenderer.invoke('dev:simulateInstallPrompt'),
    clearUpdate: () => ipcRenderer.invoke('dev:clearUpdate'),
    simulateTrayColor: (color) =>
      ipcRenderer.invoke('dev:simulateTrayColor', { color }),
    simulateTrayCount: (count) =>
      ipcRenderer.invoke('dev:simulateTrayCount', { count }),
    simulateBanner: (cta) => ipcRenderer.invoke('dev:simulateBanner', { cta }),
    simulateFallbackBanner: (cta) =>
      ipcRenderer.invoke('dev:simulateFallbackBanner', { cta }),
    simulateSuccess: () => ipcRenderer.invoke('dev:simulateSuccess'),
    simulatePrescriptConfirm: () =>
      ipcRenderer.invoke('dev:simulatePrescriptConfirm'),
    simulateToast: (kind) => ipcRenderer.invoke('dev:simulateToast', { kind }),
    errorReport: () => ipcRenderer.invoke('dev:errorReport'),
    aiReport: () => ipcRenderer.invoke('dev:aiReport'),
    clearReports: () => ipcRenderer.invoke('dev:clearReports'),
    temporaryPreview: (on) =>
      ipcRenderer.invoke('dev:temporaryPreview', { on }),
    fixtureGroupsStatus: () => ipcRenderer.invoke('dev:fixtureGroupsStatus'),
    setFixtureGroups: (on, repeat) =>
      ipcRenderer.invoke('dev:setFixtureGroups', { on, repeat }),
  },
  openConfig: (...section) =>
    ipcRenderer.invoke('window:openConfig', ...section),
  openConfigChangelog: () => ipcRenderer.invoke('window:openConfigChangelog'),
  openReport: (id) => ipcRenderer.invoke('window:openReport', id),
  pendingReports: () => ipcRenderer.invoke('reports:list'),
  onPendingReports: (cb) => subscribe('reports:list', cb),
  dismissReport: (id) => ipcRenderer.invoke('reports:dismiss', id),
  onConfigGoto: (cb) => subscribe('config:goto', cb),
  hideTray: () => ipcRenderer.invoke('window:hideTray'),
  openLogs: (arg) => ipcRenderer.invoke('window:openLogs', arg),
  openSilenced: (groupId, commandId) =>
    ipcRenderer.invoke('window:openSilenced', { groupId, commandId }),
  getSilencedForCommand: (groupId, commandId) =>
    ipcRenderer.invoke('silenced:getForCommand', { groupId, commandId }),
  setTrayHeight: (height) => ipcRenderer.invoke('tray:setHeight', height),
  getTrayPinned: () => ipcRenderer.invoke('tray:pinnedState'),
  resetTrayPosition: () => ipcRenderer.invoke('tray:resetPosition'),
  onTrayPinned: (cb) => subscribe('tray:pinned', cb),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  testNotification: () => ipcRenderer.invoke('notifications:test'),
  dismissNotification: () => ipcRenderer.invoke('notification:dismiss'),
  notificationAction: (action) =>
    ipcRenderer.invoke('notification:action', action),
  getUpdateStatus: () => ipcRenderer.invoke('updates:status'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  applyUpdate: () => ipcRenderer.invoke('updates:apply'),
  installUpdateNow: () => ipcRenderer.invoke('updates:installNow'),
  cancelScheduledInstall: () => ipcRenderer.invoke('updates:cancelSchedule'),
  onUpdateStatus: (cb) => subscribe('updates:status', cb),
  onUpdatePhase: (cb) => subscribe('updates:phase', cb),
  copyUpdateCommand: () => ipcRenderer.invoke('updates:copyCommand'),
  showUpdateDownload: () => ipcRenderer.invoke('updates:showDownload'),
  getIconBattery: () => ipcRenderer.invoke('icons:get'),
  listCustomIcons: () => ipcRenderer.invoke('customIcons:list'),
  uploadCustomIcon: () => ipcRenderer.invoke('customIcons:upload'),
  addRasterizedCustomIcon: (icon) =>
    ipcRenderer.invoke('customIcons:addRasterized', icon),
  deleteCustomIcon: (id) => ipcRenderer.invoke('customIcons:delete', { id }),
  onCustomIconsChanged: (cb) => subscribe('customIcons:changed', cb),
  getRemoteStatus: () => ipcRenderer.invoke('remote:getStatus'),
  setRemoteEnabled: (enabled) =>
    ipcRenderer.invoke('remote:setEnabled', { enabled }),
  setRemoteAutoUnlink: (enabled) =>
    ipcRenderer.invoke('remote:setAutoUnlink', { enabled }),
  setRemoteNotifyConnections: (enabled) =>
    ipcRenderer.invoke('remote:setNotifyConnections', { enabled }),
  setRemotePort: (port) => ipcRenderer.invoke('remote:setPort', { port }),
  renameRemoteDevice: (id, name) =>
    ipcRenderer.invoke('remote:renameDevice', { id, name }),
  unlinkRemoteDevice: (id) => ipcRenderer.invoke('remote:unlinkDevice', { id }),
  startRemotePairing: () => ipcRenderer.invoke('remote:startPairing'),
  cancelRemotePairing: () => ipcRenderer.invoke('remote:cancelPairing'),
  checkRemotePairCode: (requestId, code) =>
    ipcRenderer.invoke('remote:checkPairCode', { requestId, code }),
  respondRemotePairing: (requestId, accept, code) =>
    ipcRenderer.invoke('remote:respondPairing', { requestId, accept, code }),
  getRemoteSecurityCode: (id) =>
    ipcRenderer.invoke('remote:securityCode', { id }),
  renewRemoteIdentity: () => ipcRenderer.invoke('remote:renewIdentity'),
  onRemoteChanged: (cb) => subscribe('remote:changed', cb),
  onRemotePairCodeClaimed: (cb) =>
    subscribe('remote:pairCodeClaimed', () => cb()),
  onRemotePairRequest: (cb) => subscribe('remote:pairRequest', cb),
  onRemotePairRequestClosed: (cb) => subscribe('remote:pairRequestClosed', cb),
  getMcpState: () => ipcRenderer.invoke('mcp:getState'),
  getAskCommand: () => ipcRenderer.invoke('askCommand:status'),
  installAskCommand: () => ipcRenderer.invoke('askCommand:install'),
  uninstallAskCommand: () => ipcRenderer.invoke('askCommand:uninstall'),
  getMcpTemporary: () => ipcRenderer.invoke('mcp:temporary'),
  onMcpTemporary: (cb) => subscribe('mcp:temporary', cb),
  setMcpEnabled: (enabled) => ipcRenderer.invoke('mcp:setEnabled', { enabled }),
  approveMcpClient: (id, scopes) =>
    ipcRenderer.invoke('mcp:approveClient', { id, scopes }),
  rejectMcpClient: (id) => ipcRenderer.invoke('mcp:rejectClient', { id }),
  updateMcpClient: (id, patch) =>
    ipcRenderer.invoke('mcp:updateClient', { id, patch }),
  revokeMcpClient: (id) => ipcRenderer.invoke('mcp:revokeClient', { id }),
  forgetMcpClient: (id) => ipcRenderer.invoke('mcp:forgetClient', { id }),
  queryMcpAudit: (query) => ipcRenderer.invoke('mcp:queryAudit', query),
  undoMcpChange: (undoToken) => ipcRenderer.invoke('mcp:undo', { undoToken }),
  getMcpAuditSelectionInfo: (selection, view) =>
    ipcRenderer.invoke('mcp:auditSelectionInfo', { selection, view }),
  deleteMcpAudit: (selection) =>
    ipcRenderer.invoke('mcp:deleteAudit', { selection }),
  undoMcpChanges: (selection) =>
    ipcRenderer.invoke('mcp:undoChanges', { selection }),
  setMcpAuditRetention: (days) =>
    ipcRenderer.invoke('mcp:setAuditRetention', { days }),
  answerMcpConfirm: (id, answer) =>
    ipcRenderer.invoke('mcp:answerConfirm', { id, answer }),
  listMcpConfirms: () => ipcRenderer.invoke('mcp:listConfirms'),
  onMcpUpdate: (cb) => subscribe('mcp:update', cb),
  onMcpConfirmRequest: (cb) => subscribe('mcp:confirmRequest', cb),
  onMcpConfirmClosed: (cb) => subscribe('mcp:confirmClosed', cb),
  onMcpAudit: (cb) => subscribe('mcp:audit', cb),
  onMcpAuditRefresh: (cb) => subscribe('mcp:auditRefresh', () => cb()),
  exportConfig: () => ipcRenderer.invoke('config:export'),
  importConfig: () => ipcRenderer.invoke('config:import'),
  confirmImport: (args) => ipcRenderer.invoke('config:confirmImport', args),
  applyImportedConfig: (args) => ipcRenderer.invoke('config:applyImport', args),
  pickFolder: (defaultPath) =>
    ipcRenderer.invoke('dialog:pickFolder', { defaultPath }),
  listWorkflows: () => ipcRenderer.invoke('workflows:list'),
  saveWorkflow: (workflow) =>
    ipcRenderer.invoke('workflows:save', { workflow }),
  createWorkflow: (name, trigger) =>
    ipcRenderer.invoke('workflows:create', { name, trigger }),
  deleteWorkflow: (workflowId) =>
    ipcRenderer.invoke('workflows:delete', { workflowId }),
  setWorkflowEnabled: (workflowId, enabled) =>
    ipcRenderer.invoke('workflows:setEnabled', { workflowId, enabled }),
  makeStartupWorkflow: (workflowId) =>
    ipcRenderer.invoke('workflows:makeStartup', { workflowId }),
  runWorkflow: (workflowId) =>
    ipcRenderer.invoke('workflows:run', { workflowId }),
  stopWorkflow: (workflowId) =>
    ipcRenderer.invoke('workflows:stop', { workflowId }),
  retryWorkflowFrom: (workflowId, blockId) =>
    ipcRenderer.invoke('workflows:retryFrom', { workflowId, blockId }),
  getWorkflowRunStates: () => ipcRenderer.invoke('workflows:runState'),
  openWorkflowLog: (workflowId, ref = null) =>
    ipcRenderer.invoke('workflows:openLog', { workflowId, ref }),
  onWorkflowsUpdate: (cb) => subscribe('workflows:update', cb),
  onWorkflowRunState: (cb) => subscribe('workflows:runState', cb),
  setGroupHiddenInTray: (groupId, hidden) =>
    ipcRenderer.invoke('groups:setHiddenInTray', { groupId, hidden }),
  savePreScript: (groupId, data) =>
    ipcRenderer.invoke('preScripts:save', { groupId, data }),
  deletePreScript: (groupId, scriptId) =>
    ipcRenderer.invoke('preScripts:delete', { groupId, scriptId }),
  reorderPreScripts: (groupId, orderedIds) =>
    ipcRenderer.invoke('preScripts:reorder', { groupId, orderedIds }),
  getPrescriptConfirmContext: (token) =>
    ipcRenderer.invoke('prescriptConfirm:getContext', token),
  resolvePrescriptConfirm: (token, decision, extras) =>
    ipcRenderer.invoke('prescriptConfirm:resolve', {
      token,
      decision,
      ...extras,
    }),
  onPrescriptConfirmContext: (cb) => subscribe('prescriptConfirm:context', cb),
  quit: () => ipcRenderer.invoke('app:quit'),
  // Static platform value (not IPC) so renderers can adapt their text to the
  // OS synchronously at load time.
  platform: process.platform,
  arch: process.arch,
  systemVersion:
    typeof process.getSystemVersion === 'function'
      ? process.getSystemVersion()
      : '',
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  getChangelog: () => ipcRenderer.invoke('updates:changelog'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  reportIssue: (options) => ipcRenderer.invoke('app:reportIssue', options),
  reportGhAvailable: () => ipcRenderer.invoke('app:reportGhAvailable'),
  copyReport: (...subject) => ipcRenderer.invoke('app:copyReport', ...subject),
  reportPreview: (...subject) =>
    ipcRenderer.invoke('app:reportPreview', ...subject),
  openNotificationSettings: () =>
    ipcRenderer.invoke('app:openNotificationSettings'),
  confirmDirty: (context) =>
    ipcRenderer.invoke('config:confirmDirty', { context }),
  confirmCloseConfig: () => ipcRenderer.invoke('window:confirmCloseConfig'),
  onConfigCloseRequested: (cb) => {
    const handler = (): void => cb();
    ipcRenderer.on('config:closeRequested', handler);
    return () => ipcRenderer.removeListener('config:closeRequested', handler);
  },
  buildSilencePattern,
  onUpdate: (cb) => subscribe('groups:update', cb),
  onThemeChange: (cb) => subscribe('settings:theme', cb),
  onSettingsChange: (cb) => subscribe('settings:changed', cb),
  onLog: (cb) => subscribe('logs:line', cb),
  onTerminalData: (cb) => subscribe('terminal:data', cb),
  onLogsSelect: (cb) => subscribe('logs:select', cb),
  onBranchesChanged: (cb) => subscribe('branches:changed', cb),
  onActionDone: (cb) => subscribe('action:done', cb),
  onToast: (cb) => subscribe('groups:toast', cb),
};
contextBridge.exposeInMainWorld('api', api);
