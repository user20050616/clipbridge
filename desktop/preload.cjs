const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clipbridge', {
  getState: () => ipcRenderer.invoke('clipbridge:get-state'),
  pair: (url) => ipcRenderer.invoke('clipbridge:pair', url),
  unpair: () => ipcRenderer.invoke('clipbridge:unpair'),
  setAutoApply: (enabled) => ipcRenderer.invoke('clipbridge:set-auto-apply', enabled),
  openWeb: () => ipcRenderer.invoke('clipbridge:open-web'),
  onStatus: (callback) => ipcRenderer.on('clipbridge:status', (_event, data) => callback(data))
});
