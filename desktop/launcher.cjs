'use strict';
const { contextBridge, ipcRenderer } = require('electron');
let request = 0;
contextBridge.exposeInMainWorld('launcher', {
  list: () => ipcRenderer.invoke('server-list'),
  open: (kind, address) => ipcRenderer.invoke('server-open', kind, address, ++request),
  cancel: () => ipcRenderer.send('server-cancel', request),
  forget: (origin) => ipcRenderer.invoke('server-forget', origin),
});
