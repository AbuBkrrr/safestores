const { contextBridge, ipcRenderer } = require('electron');
// Only the local set-up screen uses these.
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('diil', {
    get: () => ipcRenderer.invoke('diil:get'),
    checkCloud: (x) => ipcRenderer.invoke('diil:check-cloud', x),
    checkShop: (x) => ipcRenderer.invoke('diil:check-shop', x),
    save: (c) => ipcRenderer.invoke('diil:save', c),
  });
}
