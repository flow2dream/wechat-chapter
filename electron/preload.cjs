const { contextBridge, ipcRenderer } = require('electron');

const callbacks = new Set();
const progressCallbacks = new Set();

ipcRenderer.on('wechat:state', (_event, state) => {
  for (const callback of callbacks) callback(state);
});

ipcRenderer.on('wechat:sync-progress', (_event, progress) => {
  for (const callback of progressCallbacks) callback(progress);
});

contextBridge.exposeInMainWorld('wechatDesktop', Object.freeze({
  getConfig: () => ipcRenderer.invoke('desktop:config:get'),
  saveConfig: config => ipcRenderer.invoke('desktop:config:save', config),
  importEnvConfig: () => ipcRenderer.invoke('desktop:config:import-env'),
  getStatus: () => ipcRenderer.invoke('wechat:get-status'),
  open: () => ipcRenderer.invoke('wechat:open'),
  close: () => ipcRenderer.invoke('wechat:close'),
  signOut: () => ipcRenderer.invoke('wechat:sign-out'),
  openArticle: url => ipcRenderer.invoke('wechat:open-article', url),
  syncCurrentPage: options => ipcRenderer.invoke('wechat:sync-current-page', options),
  importCsv: options => ipcRenderer.invoke('wechat:import-csv', options),
  setBounds: rect => ipcRenderer.invoke('wechat:set-bounds', rect),
  onStatus: callback => {
    if (typeof callback !== 'function') return () => {};
    callbacks.add(callback);
    return () => callbacks.delete(callback);
  },
  onSyncProgress: callback => {
    if (typeof callback !== 'function') return () => {};
    progressCallbacks.add(callback);
    return () => progressCallbacks.delete(callback);
  },
}));
