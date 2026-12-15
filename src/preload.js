'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('islandAPI', {
  getInitialState: () => ipcRenderer.invoke('island:get-state'),
  refreshAll: () => ipcRenderer.invoke('island:refresh-all'),
  refreshProvider: (id) => ipcRenderer.invoke('island:refresh-provider', id),
  updateConfig: (patch) => ipcRenderer.invoke('island:update-config', patch),
  reloadPlugins: () => ipcRenderer.invoke('island:reload-plugins'),
  openPluginsDir: () => ipcRenderer.invoke('island:open-plugins-dir'),
  openExternal: (url) => ipcRenderer.invoke('island:open-external', url),
  copyText: (text) => ipcRenderer.invoke('island:copy-text', text),
  readClipboardText: () => ipcRenderer.invoke('island:read-clipboard'),
  copyStatusLineSnippet: () => ipcRenderer.invoke('island:copy-statusline-snippet'),
  openGeminiSetup: () => ipcRenderer.invoke('island:open-gemini-setup'),
  saveGeminiCookie: (raw) => ipcRenderer.invoke('island:save-gemini-cookie', raw),
  clearGeminiCookie: () => ipcRenderer.invoke('island:clear-gemini-cookie'),
  reportRect: (rect) => ipcRenderer.send('island:rect', rect),
  requestState: (mode) => ipcRenderer.send('island:request-state', mode),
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
  onAlert: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('usage:alert', handler);
    return () => ipcRenderer.removeListener('usage:alert', handler);
  },
});
