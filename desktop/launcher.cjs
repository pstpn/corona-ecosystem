'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('launcher', {
  list: () => ipcRenderer.invoke('server-list'),
  open: (kind, address) => ipcRenderer.invoke('server-open', kind, address),
  forget: (origin) => ipcRenderer.invoke('server-forget', origin),
});
