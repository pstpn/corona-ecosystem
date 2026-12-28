'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  sources: () => ipcRenderer.invoke('screen-list'),
  select: (id) => ipcRenderer.send('screen-pick', id),
});
