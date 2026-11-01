const { contextBridge, ipcRenderer } = require('electron');

const callbacks = new Set();

ipcRenderer.on('wechat:state', (_event, state) => {
  for (const callback of callbacks) callback(state);
});

contextBridge.exposeInMainWorld('wechatDesktop', Object.freeze({
  getConfig: () => ipcRenderer.invoke('desktop:config:get'),
  saveConfig: config => ipcRenderer.invoke('desktop:config:save', config),
  importEnvConfig: () => ipcRenderer.invoke('desktop:config:import-env'),
  getStatus: () => ipcRenderer.invoke('wechat:get-status'),
  open: () => ipcRenderer.invoke('wechat:open'),
  close: () => ipcRenderer.invoke('wechat:close'),
  signOut: () => ipcRenderer.invoke('wechat:sign-out'),
  syncCurrentPage: pageType => ipcRenderer.invoke('wechat:sync-current-page', pageType),
  importCsv: pageType => ipcRenderer.invoke('wechat:import-csv', pageType),
  setBounds: rect => ipcRenderer.invoke('wechat:set-bounds', rect),
  onStatus: callback => {
    if (typeof callback !== 'function') return () => {};
    callbacks.add(callback);
    return () => callbacks.delete(callback);
  },
}));
