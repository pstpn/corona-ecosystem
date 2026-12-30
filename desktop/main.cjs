'use strict';
const {
  app,
  BrowserWindow,
  dialog,
  Menu,
  Notification,
  Tray,
  nativeImage,
  ipcMain,
  session,
  shell,
  desktopCapturer,
  systemPreferences,
} = require('electron');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { parseServer, allowedDestination, partitionFor, safeNotice, movieProxy } = require('./policy.cjs');

const file = (name) => path.join(__dirname, name);
const icon = file('build/ui/app-192.png');
const mac = process.platform === 'darwin';
const clients = new Map(),
  services = new Map(),
  pickers = new Map();
let home,
  opening,
  tray,
  quitting = false,
  closing = false,
  ru = false,
  preferences,
  config;
const words = (en, russian) => (ru ? russian : en);
const localName = (id) =>
  id === 'demo' ? words('Temporary demo', 'Демо') : words('Local workspace', 'Локальная группа');
const label = (id) =>
  id.startsWith('nearby:')
    ? words('Nearby', 'В локальной сети')
    : id.startsWith('http')
      ? new URL(id).host
      : localName(id);
const preferencesFor = (preload, partition) => ({
  preload: file(preload),
  partition,
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  navigateOnDragDrop: false,
});

function remember() {
  const tmp = config + '.new';
  fs.writeFileSync(tmp, JSON.stringify(preferences), { mode: 0o600 });
  fs.renameSync(tmp, config);
}
function showWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
const visibleClients = () => [...clients.values()].filter((client) => !client.loading);
function cancelOpening() {
  const pending = opening;
  opening = null;
  pending?.controller.abort();
}
// An explicit choice in a native menu supersedes a pending launcher request.
// Ordinary window activation (including the launcher's own dialog) does not.
function selectWorkspace(win) {
  if (!win || win.isDestroyed()) return;
  cancelOpening();
  showWindow(win);
}
function showHome() {
  if (home && !home.isDestroyed()) return showWindow(home);
  home = new BrowserWindow({
    title: 'Corona Desktop',
    backgroundColor: '#0c0d12',
    icon,
    width: 1040,
    height: 690,
    minWidth: 420,
    minHeight: 520,
    autoHideMenuBar: !mac,
    webPreferences: preferencesFor('launcher.cjs', 'persist:home'),
  });
  home.webContents.on('will-navigate', (e) => e.preventDefault());
  home.webContents.on('render-process-gone', cancelOpening);
  home.webContents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) cancelOpening();
  });
  home.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  home.on('close', (e) => {
    cancelOpening();
    if (quitting) return;
    if (visibleClients().length) {
      e.preventDefault();
      home.hide();
    } else app.quit();
  });
  home.loadFile(file('home.html'));
}
function trustedHome(e) {
  return (
    home &&
    !home.isDestroyed() &&
    e.sender === home.webContents &&
    e.senderFrame === e.sender.mainFrame &&
    e.senderFrame.url === pathToFileURL(file('home.html')).href
  );
}
function workspace(e) {
  const client = clients.get(e.sender.id);
  if (
    !client ||
    !e.senderFrame ||
    e.senderFrame !== e.sender.mainFrame ||
    !allowedDestination(e.senderFrame.url, client.origin)
  )
    return null;
  return client;
}

function startLocal(id, signal) {
  if (services.has(id)) return services.get(id).ready;
  const exe = process.platform === 'win32' ? 'corona-server.exe' : 'corona-server';
  const program = app.isPackaged
    ? path.join(process.resourcesPath, exe)
    : process.env.CORONA_BINARY || file('build/' + exe);
  const dir = app.getPath('userData');
  const args = [
    '-listen',
    '127.0.0.1:0',
    ...(id === 'demo'
      ? ['-demo', '-demo-lang', ru ? 'ru' : 'en']
      : ['-data', path.join(dir, 'Server'), '-connections', path.join(dir, 'Connections')]),
  ];
  const child = spawn(program, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    env: localEnv(),
  });
  const ready = new Promise((resolve, reject) => {
    const lines = readline.createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('host'));
    }, 20000);
    lines.on('line', (line) => {
      const server = line.match(/^Corona [^ ]+ at (http:\/\/127\.0\.0\.1:[0-9]+)$/);
      if (server) {
        clearTimeout(timer);
        resolve(server[1]);
      }
    });
    const ended = () => {
      clearTimeout(timer);
      reject(Error('host'));
      if (services.get(id)?.child !== child) return;
      services.delete(id);
      if (!quitting) {
        for (const c of [...clients.values()])
          if (c.id === id || (id === 'local' && c.id.startsWith('nearby:'))) c.win.destroy();
        showHome();
      }
    };
    child.once('error', ended);
    child.once('exit', ended);
  });
  services.set(id, { child, ready });
  // Only this attempt owns a newly spawned host. A retry or a cancelled
  // pairing must never terminate a host another window is already using.
  signal.addEventListener(
    'abort',
    () => {
      if (services.get(id)?.child !== child) return;
      for (const client of clients.values()) {
        if (!client.loading && (client.id === id || (id === 'local' && client.id.startsWith('nearby:'))))
          return;
      }
      services.delete(id);
      child.kill('SIGTERM');
    },
    { once: true }
  );
  return ready;
}
function localEnv() {
  const env = {};
  for (const k of [
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'LOCALAPPDATA',
    'USERPROFILE',
    'PATH',
    'LANG',
    'TZ',
  ])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}

async function connect(mode, raw, signal = new AbortController().signal) {
  let id, link;
  const timeout = (ms) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  if (mode === 'bridge') {
    // Only the bundled loopback host can open a freshly paired client.
    const connected = parseServer(raw);
    if (connected.type !== 'remote' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(connected.origin))
      throw Error('nearby');
    link = connected.url;
    id = 'nearby:' + connected.origin;
  } else if (mode === 'demo' || mode === 'local') {
    id = mode;
    link = await startLocal(id, signal);
  } else {
    const target = parseServer(raw);
    if (target.type === 'nearby') {
      const origin = await startLocal('local', signal);
      signal.throwIfAborted();
      const r = await fetch(origin + '/api/v1/local/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Corona-Local': '1' },
        body: JSON.stringify({ code: target.code }),
        redirect: 'error',
        signal: timeout(12000),
      });
      if (!r.ok) throw Error('nearby');
      link = (await r.json()).url;
      if (!/^http:\/\/127\.0\.0\.1:\d+\/(join#[-_A-Za-z0-9]{32})?$/.test(link)) throw Error('nearby');
      id = 'nearby:' + new URL(link).origin;
    } else {
      id = target.origin;
      link = target.url;
    }
  }
  signal.throwIfAborted();
  const origin = new URL(link).origin;
  const existing = visibleClients().find((c) => c.id === id);
  if (existing) {
    if (new URL(link).hash) {
      const result = await dialog.showMessageBox(mode === 'bridge' ? existing.win : home, {
        signal,
        message: words('Open this invitation?', 'Открыть приглашение?'),
        detail: words(
          'Reloading this window interrupts any active call.',
          'При перезагрузке окна текущий звонок прервётся.'
        ),
        buttons: [words('Cancel', 'Отмена'), words('Open', 'Открыть')],
        cancelId: 0,
      });
      signal.throwIfAborted();
      if (result.response !== 1) return { cancelled: true };
      await existing.win.loadURL(link);
    }
    signal.throwIfAborted();
    showWindow(existing.win);
    home.hide();
    return { ok: true };
  }
  const status = await fetch(origin + '/api/v1/status', {
    signal: timeout(10000),
    redirect: 'error',
    credentials: 'omit',
  });
  if (!status.ok || (await status.json()).name !== 'Corona') throw Error('host-unreachable');
  signal.throwIfAborted();
  // Two simultaneous clicks while status was pending should open one window.
  const nowOpen = [...clients.values()].find((c) => c.id === id);
  if (nowOpen) {
    if (nowOpen.loading) return { cancelled: true };
    showWindow(nowOpen.win);
    home.hide();
    return { ok: true };
  }
  const partition = id === 'demo' || id.startsWith('nearby:') ? 'session-' + id : partitionFor(id);
  const ses = session.fromPartition(partition);
  const win = new BrowserWindow({
    width: 1250,
    height: 850,
    minWidth: 420,
    minHeight: 540,
    backgroundColor: '#101014',
    show: false,
    title: 'Corona · ' + label(id),
    icon,
    autoHideMenuBar: !mac,
    webPreferences: { ...preferencesFor('bridge.cjs', partition), backgroundThrottling: false },
  });
  const key = win.webContents.id;
  const client = {
    win,
    id,
    origin,
    loading: true,
    permissions: new Set(),
    notifications: new Map(),
    lastAlert: 0,
  };
  clients.set(key, client);
  secureSession(ses, client);
  const wc = win.webContents;
  wc.on('login', (event, _details, info, reply) => {
    const relay = client.videoRoute;
    if (
      !relay ||
      !info.isProxy ||
      info.host !== relay.host ||
      info.port !== relay.port ||
      info.realm !== 'Corona Video'
    )
      return;
    event.preventDefault();
    reply(relay.user, relay.ticket);
  });
  wc.on('will-navigate', (e) => {
    const url = e.url;
    if (allowedDestination(url, origin)) return;
    e.preventDefault();
    if (id === 'local' && /^http:\/\/127\.0\.0\.1:\d+\/(join#[-_A-Za-z0-9]{32})?$/.test(url)) {
      connect('bridge', url).catch(() => connectionError(win));
      return;
    }
    external(client, url);
  });
  wc.on('will-redirect', (e) => {
    if (!allowedDestination(e.url, origin)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (allowedDestination(url, origin) && new URL(url).pathname.startsWith('/docs')) {
      const docs = new BrowserWindow({
        title: 'Corona',
        width: 1060,
        height: 810,
        webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      docs.webContents.setWindowOpenHandler(({ url: next }) => {
        external(client, next);
        return { action: 'deny' };
      });
      const withinServer = (e) => {
        if (!allowedDestination(e.url, origin)) e.preventDefault();
      };
      docs.webContents.on('will-navigate', withinServer);
      docs.webContents.on('will-redirect', withinServer);
      docs.loadURL(url).catch(() => docs.close());
    } else external(client, url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (!quitting && tray && preferences.background) {
      e.preventDefault();
      // Closing a window must never quietly leave a microphone, camera, or
      // screen recording running. Minimize if the call should keep going.
      if (client.callOpen) {
        if (client.confirming) return;
        client.confirming = true;
        dialog
          .showMessageBox(win, {
            message: words('Leave this call?', 'Выйти из звонка?'),
            detail: words(
              'Minimize the window to stay in the call.',
              'Чтобы остаться в звонке, сверните окно.'
            ),
            buttons: [words('Cancel', 'Отмена'), words('Leave and close', 'Выйти и закрыть')],
            cancelId: 0,
            defaultId: 0,
          })
          .then(({ response }) => {
            if (response === 1 && !win.isDestroyed()) wc.send('end-call');
          })
          .catch(() => {})
          .finally(() => {
            client.confirming = false;
          });
        return;
      }
      win.hide();
    }
  });
  win.on('closed', () => {
    if (client.videoRoute) ses.setProxy({ mode: 'system' }).catch(() => {});
    clients.delete(key);
    for (const n of client.notifications.values()) n.close();
    if (!quitting && !client.loading) {
      rebuildMenus();
      if (!visibleClients().length) showHome();
    }
  });
  win.on('focus', () => win.flashFrame(false));
  wc.on('page-title-updated', (e, title) => {
    e.preventDefault();
    win.setTitle(title.slice(0, 100) + ' · ' + label(id));
  });
  wc.on('render-process-gone', () => {
    if (!quitting && !win.isDestroyed()) {
      win.destroy();
      if (!client.loading) showHome();
    }
  });
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) client.callOpen = false;
  });
  // Until loadURL completes this is a private, provisional window. Cancelling
  // it also stops slow subresources and prevents a late focus or recent entry.
  const stop = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  const loading = timeout(20000);
  loading.addEventListener('abort', stop, { once: true });
  try {
    await win.loadURL(link);
    loading.throwIfAborted();
    if (win.isDestroyed()) throw Error('host-unreachable');
  } catch (cause) {
    stop();
    throw Error('host-unreachable', { cause });
  } finally {
    loading.removeEventListener('abort', stop);
  }
  client.loading = false;
  if (mode === 'remote' && id.startsWith('http')) {
    preferences.recent = [id, ...preferences.recent.filter((x) => x !== id)].slice(0, 10);
    remember();
  }
  rebuildMenus();
  showWindow(win);
  home.hide();
  return { ok: true };
}

function connectionError(win) {
  if (!win.isDestroyed())
    dialog
      .showMessageBox(win, {
        message: words('Could not open this invitation.', 'Не удалось открыть приглашение.'),
      })
      .catch(() => {});
}
async function external(client, text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || client.prompt) return;
  client.prompt = true;
  try {
    const result = await dialog.showMessageBox(client.win, {
      message: words('Open in your browser?', 'Открыть в браузере?'),
      detail: url.origin,
      buttons: [words('Cancel', 'Отмена'), words('Open', 'Открыть')],
      cancelId: 0,
      defaultId: 0,
    });
    if (result.response === 1) await shell.openExternal(url.href);
  } catch {
    connectionError(client.win);
  } finally {
    client.prompt = false;
  }
}
function secureSession(ses, c) {
  const trusted = (wc, url) =>
    !c.win.isDestroyed() &&
    wc === c.win.webContents &&
    allowedDestination(url, c.origin) &&
    allowedDestination(wc.getURL(), c.origin);
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (!trusted(wc, origin) || details?.isMainFrame === false) return false;
    if (permission === 'notifications') return preferences.alerts.includes(c.id);
    if (permission !== 'media') return false;
    return c.permissions.has(details?.mediaType);
  });
  ses.setPermissionRequestHandler(async (wc, permission, reply, details) => {
    if (!trusted(wc, details.requestingUrl || wc?.getURL()) || details.isMainFrame === false)
      return reply(false);
    if (permission === 'notifications') return reply(preferences.alerts.includes(c.id));
    if (permission === 'display-capture') {
      // Electron also uses this permission for source-specific capture. Do not
      // reuse camera consent or silently approve legacy desktop constraints.
      if (!c.win.isFocused() || c.sharingPrompt) return reply(false);
      c.sharingPrompt = true;
      try {
        const result = await dialog.showMessageBox(c.win, {
          message: words('Allow screen sharing this time?', 'Разрешить показ экрана в этот раз?'),
          detail: c.origin,
          buttons: [words('Cancel', 'Отмена'), words('Share', 'Показать')],
          cancelId: 0,
          defaultId: 0,
        });
        return reply(result.response === 1 && trusted(wc, details.requestingUrl));
      } catch {
        return reply(false);
      } finally {
        c.sharingPrompt = false;
      }
    }
    if (permission !== 'media') return reply(false);
    const types = details.mediaTypes || [];
    if (!types.length || types.some((t) => !['audio', 'video'].includes(t))) return reply(false);
    if (types.every((t) => c.permissions.has(t))) return reply(true);
    try {
      const devices = types
        .map((t) => (t === 'audio' ? words('microphone', 'микрофон') : words('camera', 'камера')))
        .join(', ');
      const result = await dialog.showMessageBox(c.win, {
        message: words('Allow access to these devices?', 'Разрешить доступ к устройствам?'),
        detail: c.origin + ' · ' + devices,
        buttons: [words('Deny', 'Запретить'), words('Allow', 'Разрешить')],
        cancelId: 0,
        defaultId: 0,
      });
      if (result.response !== 1 || !trusted(wc, wc.getURL())) return reply(false);
      if (mac)
        for (const type of types)
          if (!(await systemPreferences.askForMediaAccess(type === 'audio' ? 'microphone' : 'camera')))
            return reply(false);
      if (!trusted(wc, details.requestingUrl)) return reply(false);
      for (const type of types) c.permissions.add(type);
      reply(true);
    } catch {
      reply(false);
    }
  });
  ses.setDisplayMediaRequestHandler(
    async (request, reply) => {
      if (
        !request.userGesture ||
        !request.videoRequested ||
        c.win.isDestroyed() ||
        request.frame !== c.win.webContents.mainFrame ||
        !allowedDestination(request.securityOrigin, c.origin)
      )
        return reply({});
      try {
        const picked = await chooseScreen(c.win);
        return reply(
          picked && !c.win.isDestroyed() && request.frame === c.win.webContents.mainFrame
            ? { video: picked }
            : {}
        );
      } catch {
        return reply({});
      }
    },
    { useSystemPicker: true }
  );
  const handleDownload = (_, item, wc) => {
    if (!trusted(wc, wc?.getURL())) {
      item.cancel();
      return;
    }
    item.setSaveDialogOptions({
      title: words('Save file', 'Сохранить файл'),
      defaultPath: path.basename(item.getFilename()),
    });
  };
  ses.on('will-download', handleDownload);
  c.win.once('closed', () => {
    ses.removeListener('will-download', handleDownload);
    ses.setPermissionCheckHandler(null);
    ses.setPermissionRequestHandler(null);
    ses.setDisplayMediaRequestHandler(null);
  });
}

async function chooseScreen(parent) {
  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 360, height: 210 },
  });
  if (!sources.length || parent.isDestroyed()) return null;
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      parent,
      modal: true,
      width: 830,
      height: 550,
      minWidth: 420,
      minHeight: 330,
      backgroundColor: '#0c0d12',
      autoHideMenuBar: true,
      webPreferences: preferencesFor('picker.cjs', 'screen-picker'),
    });
    const key = win.webContents.id;
    const reply = (source) => {
      pickers.delete(key);
      resolve(source);
    };
    pickers.set(key, { win, sources, reply });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.once('closed', () => reply(null));
    win.loadFile(file('share.html')).catch(() => win.close());
  });
}

function rebuildMenus() {
  const focus = () => clients.get(BrowserWindow.getFocusedWindow()?.webContents.id) || visibleClients()[0];
  const command = (cmd) => () => {
    const c = focus();
    if (c) {
      selectWorkspace(c.win);
      c.win.webContents.send(cmd);
    }
  };
  const serverItems = [
    {
      label: words('Connect to server…', 'Подключиться к серверу…'),
      accelerator: 'CmdOrCtrl+Shift+S',
      click: showHome,
    },
    ...visibleClients().map((c) => ({ label: label(c.id), click: () => selectWorkspace(c.win) })),
  ];
  const background = {
    label: words('Stay available when closed', 'Оставаться на связи после закрытия окна'),
    type: 'checkbox',
    checked: preferences.background,
    enabled: !!tray,
    click: (item) => {
      preferences.background = item.checked;
      remember();
      rebuildMenus();
    },
  };
  const exit = { role: 'quit', label: words('Quit Corona', 'Завершить Corona'), accelerator: 'CmdOrCtrl+Q' };
  if (tray)
    tray.setContextMenu(Menu.buildFromTemplate([...serverItems, { type: 'separator' }, background, exit]));
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [{ role: 'appMenu' }] : []),
      {
        label: words('Servers', 'Серверы'),
        submenu: [
          ...serverItems,
          { type: 'separator' },
          background,
          { role: 'close' },
          ...(mac ? [] : [exit]),
        ],
      },
      { role: 'editMenu' },
      {
        label: words('Workspace', 'Группа'),
        submenu: [
          {
            label: words('Switch space', 'Сменить группу'),
            accelerator: 'CmdOrCtrl+Shift+K',
            click: command('switch-space'),
          },
          {
            label: words('Open calls', 'Открыть звонки'),
            accelerator: 'CmdOrCtrl+Shift+J',
            click: command('open-calls'),
          },
          {
            label: words('Toggle microphone', 'Включить или выключить микрофон'),
            accelerator: 'CmdOrCtrl+Shift+M',
            click: command('mute-mic'),
          },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ])
  );
}

function installIPC() {
  ipcMain.handle('video-route', async (event, grant) => {
    const client = workspace(event);
    if (!client) return false;
    const ses = event.sender.session;
    if (grant === null) {
      if (client.videoRoute) {
        client.videoRoute = null;
        await ses.setProxy({ mode: 'system' });
      }
      return false;
    }
    const route = movieProxy(client.origin, grant);
    if (!route || (await ses.resolveProxy(client.origin)) !== 'DIRECT') return false;
    client.videoRoute = route;
    await ses.setProxy({ mode: 'pac_script', pacScript: route.pacScript });
    return true;
  });
  ipcMain.handle('server-list', (e) => (trustedHome(e) ? preferences.recent : []));
  ipcMain.on('server-cancel', (e, request) => {
    if (trustedHome(e) && opening?.request === request) cancelOpening();
  });
  ipcMain.handle('server-open', async (e, kind, value, request) => {
    if (
      !trustedHome(e) ||
      !['remote', 'local', 'demo'].includes(kind) ||
      !Number.isSafeInteger(request) ||
      request < 1
    )
      return { error: 'address' };
    cancelOpening();
    const operation = { request, controller: new AbortController() };
    opening = operation;
    try {
      return await connect(kind, value, operation.controller.signal);
    } catch (err) {
      if (operation.controller.signal.aborted) return { cancelled: true };
      operation.controller.abort();
      return {
        error: ['address', 'https', 'nearby', 'host'].includes(err.message) ? err.message : 'unavailable',
      };
    } finally {
      if (opening === operation) opening = null;
    }
  });
  ipcMain.handle('server-forget', async (e, id) => {
    if (!trustedHome(e) || !preferences.recent.includes(id)) return false;
    const result = await dialog.showMessageBox(home, {
      message: words('Forget this server and sign out locally?', 'Забыть сервер и выйти на этом устройстве?'),
      detail: id,
      buttons: [words('Cancel', 'Отмена'), words('Forget', 'Забыть')],
      cancelId: 0,
    });
    if (result.response !== 1) return false;
    for (const c of clients.values()) if (c.id === id) c.win.destroy();
    await session.fromPartition(partitionFor(id)).clearStorageData();
    preferences.recent = preferences.recent.filter((v) => v !== id);
    preferences.alerts = preferences.alerts.filter((v) => v !== id);
    remember();
    return true;
  });
  ipcMain.handle('screen-list', (e) => {
    const picker = pickers.get(e.sender.id);
    if (!picker || e.senderFrame !== e.sender.mainFrame) return [];
    return picker.sources.map(({ id, name, thumbnail }) => ({ id, name, image: thumbnail.toDataURL() }));
  });
  ipcMain.on('screen-pick', (e, id) => {
    const picker = pickers.get(e.sender.id);
    if (!picker || e.senderFrame !== e.sender.mainFrame) return;
    picker.reply(picker.sources.find((s) => s.id === id));
    picker.win.close();
  });
  ipcMain.on('servers', (e) => {
    if (workspace(e)) showHome();
  });
  ipcMain.on('call-window', (e, open, hide) => {
    const c = workspace(e);
    if (!c || typeof open !== 'boolean') return;
    c.callOpen = open;
    if (!open && hide === true) c.win.hide();
  });
  ipcMain.on('dismiss-call', (e) => {
    const client = workspace(e);
    if (!client) return;
    client.notifications.get('ring')?.close();
    if (!client.win.isDestroyed()) client.win.flashFrame(false);
  });
  ipcMain.handle('allow-alerts', async (e, enable) => {
    const c = workspace(e);
    if (!c || typeof enable !== 'boolean') return false;
    if (enable && !preferences.alerts.includes(c.id)) {
      const answer = await dialog.showMessageBox(c.win, {
        message: words('Allow desktop notifications?', 'Разрешить уведомления на компьютере?'),
        detail: label(c.id),
        buttons: [words('Cancel', 'Отмена'), words('Allow', 'Разрешить')],
        cancelId: 0,
      });
      if (answer.response !== 1) return false;
      preferences.alerts.push(c.id);
    } else if (!enable) preferences.alerts = preferences.alerts.filter((v) => v !== c.id);
    remember();
    return true;
  });
  ipcMain.on('received', (e, input) => {
    const c = workspace(e),
      data = safeNotice(input);
    if (!c || !data || !preferences.alerts.includes(c.id) || c.win.isFocused() || !Notification.isSupported())
      return;
    const ring = data.kind === 'ring';
    if (!ring && Date.now() - c.lastAlert < 1200) return;
    c.lastAlert = Date.now();
    const key = ring ? 'ring' : 'message';
    c.notifications.get(key)?.close();
    const n = new Notification({
      title: 'Corona · ' + label(c.id),
      body: ring
        ? words('Incoming call', 'Входящий звонок')
        : words('New activity in Corona', 'Новая активность в Corona'),
      icon,
      timeoutType: ring ? 'never' : 'default',
    });
    c.notifications.set(key, n);
    n.on('click', () => {
      if (!c.win.isDestroyed()) {
        selectWorkspace(c.win);
        c.win.webContents.send('open-notice', data);
      }
    });
    n.on('close', () => {
      if (c.notifications.get(key) !== n) return;
      c.notifications.delete(key);
      if (ring && !c.win.isDestroyed()) c.win.flashFrame(false);
    });
    if (ring) c.win.flashFrame(true);
    n.show();
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('org.pstpn.corona.desktop');
  app.on('second-instance', () => showHome());
  app.on('activate', () => showWindow(visibleClients()[0]?.win || home));
  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    cancelOpening();
    const tasks = [...services.values()].map(
      ({ child }) =>
        new Promise((resolve) => {
          child.once('exit', resolve);
          child.kill('SIGTERM');
        })
    );
    Promise.race([Promise.all(tasks), new Promise((resolve) => setTimeout(resolve, 7000))]).finally(() => {
      quitting = true;
      app.quit();
    });
  });
  app.whenReady().then(() => {
    ru = app.getLocale().startsWith('ru');
    config = path.join(app.getPath('userData'), 'servers.json');
    preferences = { recent: [], alerts: [], background: true };
    try {
      const saved = JSON.parse(fs.readFileSync(config, 'utf8'));
      preferences.recent = saved.recent.filter((v) => parseServer(v).origin === v);
      preferences.alerts = saved.alerts.filter((v) => v === 'local' || preferences.recent.includes(v));
      preferences.background = saved.background !== false;
    } catch {}
    installIPC();
    try {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: mac ? 18 : 24 }));
      tray.setToolTip('Corona Desktop');
      tray.on('click', () => {
        const client = visibleClients()[0];
        if (client) selectWorkspace(client.win);
        else showHome();
      });
    } catch {
      preferences.background = false;
    }
    rebuildMenus();
    showHome();
  });
}
