'use strict';
// A workspace is remote content. Never expose Electron, files, shell, tokens,
// or general IPC to it. The main process revalidates every call.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('coronaDesktop', {
  notify: ({ kind, space, room }) => ipcRenderer.send('received', { kind, space, room }),
  dismissCall: () => ipcRenderer.send('dismiss-call'),
  alerts: (enabled) => ipcRenderer.invoke('allow-alerts', enabled),
  switchServer: () => ipcRenderer.send('servers'),
  videoRoute: (grant) => ipcRenderer.invoke('video-route', grant),
  onNotice: (handler) => {
    ipcRenderer.on('open-notice', (_, message) => handler(message));
  },
});
ipcRenderer.on('switch-space', () => document.querySelector('[data-action="switch"]')?.click());
ipcRenderer.on('open-calls', () => document.querySelector('[data-nav="calls"]')?.click());
ipcRenderer.on('mute-mic', () => document.querySelector('#rtc-window [data-rtc="mic"]')?.click());

// Keep call-window lifetime in the isolated preload. Only hide after the room
// has removed itself and its media tracks have stopped.
window.addEventListener('DOMContentLoaded', () => {
  let open = false,
    hide = false;
  const changed = () => {
    const current = !!document.querySelector('#rtc-window');
    if (current === open) return;
    open = current;
    ipcRenderer.send('call-window', open, !open && hide);
    if (!open) hide = false;
  };
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { childList: true });
  changed();
  ipcRenderer.on('end-call', () => {
    const room = document.querySelector('#rtc-window');
    if (!room) return;
    const leave = room.querySelector('[data-rtc="leave"]');
    const close = room.querySelector('[data-rtc="close"]');
    hide = true;
    (close?.hidden ? leave : close)?.click();
  });
});
