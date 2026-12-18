'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('islandAPI', {
  getInitialState: () => ipcRenderer.invoke('island:get-state'),
  getMagpieUsage: () => ipcRenderer.invoke('island:magpie-usage'),
  getMagpieLive: () => ipcRenderer.invoke('island:magpie-live'),
  getLocalSources: () => ipcRenderer.invoke('island:local-sources'),
  getQuotaTrend: (providerId, selectedSlot) => ipcRenderer.invoke('island:quota-trend', providerId, selectedSlot),
  getEtaMap: () => ipcRenderer.invoke('island:eta-map'),
  saveExport: (opts) => ipcRenderer.invoke('island:save-export', opts || {}),
  getLocalTokens: (source) => ipcRenderer.invoke('island:local-tokens', source),
  refreshAll: () => ipcRenderer.invoke('island:refresh-all'),
  refreshProvider: (accountId) => ipcRenderer.invoke('island:refresh-provider', accountId),
  updateConfig: (patch) => ipcRenderer.invoke('island:update-config', patch),

  // Account & Layout Center
  openAccountCenter: (opts) => ipcRenderer.invoke('island:open-account-center', opts || {}),
  testAccount: (draft) => ipcRenderer.invoke('island:test-account', draft),
  saveAccount: (draft) => ipcRenderer.invoke('island:save-account', draft),
  deleteAccount: (accountId) => ipcRenderer.invoke('island:delete-account', accountId),
  reorderAccounts: (orderedIds) => ipcRenderer.invoke('island:reorder-accounts', orderedIds),
  updateAccountMeta: (accountId, patch) => ipcRenderer.invoke('island:update-account-meta', accountId, patch),

  // Plugins & OS helpers
  reloadPlugins: () => ipcRenderer.invoke('island:reload-plugins'),
  openPluginsDir: () => ipcRenderer.invoke('island:open-plugins-dir'),
  openExternal: (url) => ipcRenderer.invoke('island:open-external', url),
  copyText: (text) => ipcRenderer.invoke('island:copy-text', text),
  readClipboardText: () => ipcRenderer.invoke('island:read-clipboard'),
  copyStatusLineSnippet: () => ipcRenderer.invoke('island:copy-statusline-snippet'),

  // Dynamic Island window geometry
  reportRect: (rect) => ipcRenderer.send('island:rect', rect),
  requestState: (mode) => ipcRenderer.send('island:request-state', mode),

  // Subscriptions
  onUsageUpdate: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('usage:update', handler);
    return () => ipcRenderer.removeListener('usage:update', handler);
  },
  onModeChange: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('island:mode', handler);
    return () => ipcRenderer.removeListener('island:mode', handler);
  },
  onMagpieLive: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('magpie:live', handler);
    return () => ipcRenderer.removeListener('magpie:live', handler);
  },
  onAlert: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('usage:alert', handler);
    return () => ipcRenderer.removeListener('usage:alert', handler);
  },
  onCenterNavigate: (cb) => {
    const handler = (_e, opts) => cb(opts);
    ipcRenderer.on('center:navigate', handler);
    return () => ipcRenderer.removeListener('center:navigate', handler);
  },
});
