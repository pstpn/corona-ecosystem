'use strict';
const S = {
  info: {},
  user: null,
  app: 'home',
  sid: 0,
  rid: 0,
  space: null,
  spaces: [],
  rooms: [],
  members: [],
  files: [],
  messages: [],
  events: [],
  responses: [],
  query: '',
  more: false,
  reply: null,
  filter: '',
  order: 'latest',
  view: 'grid',
  past: false,
  selectedDate: 0,
  month: new Date(),
  invite: '',
};
S.month.setDate(1);
let stream,
  refreshTimer,
  turn = 0,
  snapshotTurn = 0,
  freshUntil = 0;
const spaceFields = ['space', 'members', 'events', 'rooms', 'files', 'responses'];
function adoptSpace(data) {
  for (const k of spaceFields) S[k] = data[k];
  S.spaces = S.spaces.map((sp) => (sp.id === S.sid ? S.space : sp));
  freshUntil = performance.now() + 30000;
}
function disconnect() {
  freshUntil = 0;
  liveRoom?.leave();
  clearTimeout(refreshTimer);
  stream?.close();
  stream = null;
}
function network(online) {
  const status = $('#network');
  if (!status) return;
  status.hidden = online;
  status.textContent = online ? '' : tr('Reconnecting to your server…');
}
async function loadIdentity() {
  const data = await api('/me');
  S.user = data.user;
  S.canViewUsage = data.serverUsage === true;
  S.spaces = data.spaces;
  S.nearby = data.nearby || '';
}
const alertKey = () => 'alerts:' + S.user?.id;
function canAlert() {
  return window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator;
}
function alertOn() {
  return canAlert() && Notification.permission === 'granted' && saved.get(alertKey()) === 'on';
}
async function toggleAlerts() {
  if (alertOn()) {
    saved.set(alertKey(), null);
    settings();
    return;
  }
  if (!canAlert()) {
    notify(tr('This browser does not support alerts.'));
    return;
  }
  if ((await Notification.requestPermission()) !== 'granted') {
    notify(tr('Allow notifications in your browser settings first.'));
    return;
  }
  saved.set(alertKey(), 'on');
  settings();
  notify(tr('Alerts enabled while Corona is open.'));
}
async function signal(update) {
  if (!document.hidden || !alertOn() || !update.room || !update.actor || update.actor === S.user.id) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active) return;
  const text = {
    message: tr('You have a new message.'),
    events: tr('Someone planned an event.'),
    files: tr('Someone shared a file.'),
    call: tr('Someone started a call.'),
  }[update.kind];
  if (!text) return;
  await registration.showNotification('Corona', {
    body: text,
    icon: '/assets/app-192.png',
    tag: 'corona-' + update.space + '-' + update.room,
    data: { space: update.space, room: update.room },
  });
}
function listen() {
  if (stream || !S.user) return;
  let connected = false;
  stream = new EventSource(apiRoot + '/watch');
  stream.onerror = () => {
    freshUntil = 0;
    network(false);
  };
  stream.onmessage = (event) => {
    const update = JSON.parse(event.data);
    network(true);
    if (update.kind === 'ready') {
      if (connected) reconnect();
      connected = true;
      return;
    }
    if (update.kind === 'sharing-on') {
      if (S.info.localDesktop) {
        S.info.wifi = true;
        redrawNetwork();
        loadIdentity().then(redrawNetwork).catch(report);
      }
      return;
    }
    if (update.kind === 'sharing-off') {
      if (S.info.localDesktop) {
        S.nearby = '';
        S.info.wifi = false;
        redrawNetwork();
        if (modal.matches('.delivery-dialog[open]')) invite().catch(report);
        else if (modal.matches('.device-sheet[open]')) closeModal();
        else if (modal.matches('.share-settings[open]')) shareSettings();
      }
      return;
    }
    if (update.kind === 'call') {
      if (update.actor && update.actor !== S.user?.id && !activeCalls.some((c) => c.room === update.room))
        signal(update).catch(() => {});
      refreshCalls().catch(report);
      return;
    }
    if (update.space === S.sid && !['message', 'change'].includes(update.kind)) freshUntil = 0;
    if (update.kind === 'removed' && update.space === liveSpace) liveRoom?.leave(tr('You left the space.'));
    if (update.kind === 'removed' || update.kind === 'space' || update.kind === 'members') {
      refreshCalls().catch(report);
      return reconnect();
    }
    signal(update).catch(() => {});
    if (update.space !== S.sid) {
      if (['message', 'events', 'files'].includes(update.kind))
        loadIdentity().then(updateOtherSpaces).catch(report);
      return;
    }
    if (update.kind === 'message' && S.app === 'chat' && update.room === S.rid && !S.query) {
      receiveMessages(update.id).catch(report);
      return;
    }
    if (update.kind === 'change' && S.app === 'chat' && update.room === S.rid) {
      loadMessages('refresh').catch(report);
      return;
    }
    freshUntil = 0;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshSpace().catch(report), 85);
  };
}
function updateOtherSpaces() {
  const unread = S.spaces.filter((sp) => sp.id !== S.sid).reduce((n, sp) => n + sp.unread, 0);
  const control = $('.switch');
  if (control) {
    $('.unread', control)?.remove();
    control.insertAdjacentHTML('beforeend', statusBadge(unread));
  }
  const links = $('#direct-list');
  if (links) links.innerHTML = directList();
  if (S.app !== 'home')
    document.title =
      (unread ? '(' + unread + ') ' : '') +
      products[S.app] +
      (S.space ? ' · ' + S.space.name : '') +
      ' · Corona';
}
async function reconnect() {
  try {
    await loadIdentity();
    if (!S.spaces.some((g) => g.id === S.sid) && S.app !== 'home') {
      closeModal();
      await go('spaces', 0, 0, true);
    } else await refreshSpace();
  } catch (e) {
    if (e.code !== 401) network(false);
  }
}
async function snapshot() {
  const key = ++snapshotTurn,
    space = S.sid;
  if (!space) return;
  const data = await api(base());
  if (space !== S.sid || key !== snapshotTurn) return;
  adoptSpace(data);
  if (!S.rooms.some((r) => r.id === S.rid)) S.rid = S.rooms[0]?.id || 0;
}
async function refreshSpace() {
  if (!S.user || !S.sid || !S.space || S.app === 'home') return;
  const view = turn;
  await snapshot();
  if (view !== turn || !$('#panel') || !S.space) return;
  const pendingInvite = $('.delivery', modal);
  if (pendingInvite?.checkAcceptance) pendingInvite.checkAcceptance();
  const tab = $('[data-nav="chat"]');
  if (tab) {
    $('.unread', tab)?.remove();
    tab.insertAdjacentHTML('beforeend', statusBadge(S.space.unread));
  }
  if ($('.switch'))
    $('.switch').innerHTML =
      tag(S.space.color, S.space.name) + '<span>' + esc(S.space.name) + '</span>' + icon('down', 15);
  if (S.app === 'chat') {
    $('#room-list').innerHTML = S.rooms.map(channelLink).join('');
    if ($('#channel-picker')) $('#channel-picker').innerHTML = S.rooms.map(channelLink).join('');
    $('.chat-context').innerHTML = contextPanel();
    applyPause();
    await loadMessages('refresh');
  } else if (S.app === 'drive') renderFiles();
  else if (S.app === 'events') renderEvents();
  else if (S.app === 'calls') refreshCalls().catch(report);
  else renderScreen();
  updateOtherSpaces();
  const shown = $('.event-detail', modal);
  if (modal.open && shown) eventDetail(Number(shown.dataset.event));
}
let stopWatchingChat;
function renderScreen() {
  stopWatchingChat?.();
  stopWatchingChat = null;
  const panel = $('#panel');
  if (!panel) return;
  const prev = $('.orbit', panel);
  if (!S.space) {
    panel.innerHTML = noSpace();
    return;
  }
  panel.innerHTML = {
    spaces: spaceScreen,
    chat: chatPanel,
    drive: driveScreen,
    events: eventsScreen,
    calls: callsScreen,
  }[S.app]();
  if (S.app === 'spaces') {
    if (prev && orbit) {
      $('.orbit', panel).replaceWith(prev);
    } else mountRing({ scale: 0.65, fps: 24 });
  }
  if (S.app === 'calls') {
    drawWaves();
    displayCalls();
  }
  if (S.app === 'drive') renderFiles();
  if (S.app === 'events') renderEvents();
  if (S.app === 'chat') {
    stopWatchingChat = watchConversation($('#log'));
    resizeComposer();
    applyPause();
  }
}
function moveSelection(previous) {
  const next = $('.tabs a[aria-current]');
  if (!next || !previous || !next.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const target = next.getBoundingClientRect(),
    vertical = matchMedia('(min-width:1000px)').matches;
  const delta = vertical ? previous.top - target.top : previous.left - target.left;
  if (Math.abs(delta) < 3 || Math.abs(delta) > (vertical ? innerHeight : innerWidth)) return;
  const mark = $('.selection-cue', next);
  if (!mark) return;
  const key = vertical ? 'translateY' : 'translateX';
  mark.animate([{ transform: key + '(' + delta + 'px)' }, { transform: key + '(0px)' }], {
    duration: 195,
    easing: 'cubic-bezier(.16,.76,.35,1)',
  });
}
async function go(app, sid = S.sid, rid = 0, replace = false, detail = null) {
  const seq = ++turn;
  disconnectSound();
  waveMotion?.stop();
  ++historyTurn;
  closeModal();
  if (app === 'home' || !S.user) {
    stopWatchingChat?.();
    stopWatchingChat = null;
    orbit?.destroy();
    orbit = null;
    S.app = 'home';
    window.history[replace ? 'replaceState' : 'pushState']({}, '', '/');
    landing();
    if (app !== 'home') account(S.info.needsSetup ? 'setup' : 'login');
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(products, app)) app = 'spaces';
  if (sid && !S.spaces.some((g) => g.id === sid)) {
    notify(tr('Join this space to open the link.'));
    detail = null;
  }
  const target =
    S.spaces.find((g) => g.id === sid)?.id ||
    S.spaces.find((g) => g.id === Number(saved.get('current:' + S.user.id)))?.id ||
    S.spaces[0]?.id ||
    0;
  // Use only the active, watched space. Deep links, account changes,
  // stale data and reconnects always recheck access with the server.
  const reuse =
    target &&
    target === S.sid &&
    S.space?.id === target &&
    !replace &&
    !detail &&
    (!rid || S.rooms.some((r) => r.id === rid)) &&
    stream?.readyState === EventSource.OPEN &&
    performance.now() < freshUntil &&
    S.app !== 'home' &&
    $('#panel') !== null;
  const data = reuse
    ? S
    : target
      ? await api('/spaces/' + target)
      : { space: null, members: [], rooms: [], events: [], responses: [], files: [] };
  if (seq !== turn) return;
  ++snapshotTurn;
  orbit?.destroy();
  orbit = null;
  const from = S.app;
  S.sid = target;
  S.app = app;
  if (!reuse) activeCalls = [];
  document.documentElement.dataset.app = app;
  const lastRoom = Number(saved.get('room:' + S.user.id + ':' + target));
  S.rid = data.rooms.find((r) => r.id === (rid || lastRoom))?.id || data.rooms[0]?.id || 0;
  if (S.sid && S.rid) saved.set('room:' + S.user.id + ':' + S.sid, String(S.rid));
  if (S.sid) saved.set('last-app:' + S.user.id, app);
  S.query = '';
  S.messages = [];
  S.more = false;
  S.reply = null;
  S.filter = '';
  S.selectedDate = 0;
  S.past = false;
  if (!reuse) adoptSpace(data);
  if (S.sid) saved.set('current:' + S.user.id, String(S.sid));
  const url = new URL('/' + app, location.origin);
  if (S.sid) url.searchParams.set('space', S.sid);
  if (app === 'chat' && S.rid) url.searchParams.set('room', S.rid);
  if (detail) url.searchParams.set(detail.type, detail.id);
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  document.title = products[app] + (S.space ? ' · ' + S.space.name : '') + ' · Corona';
  $('link[rel=manifest]').href = '/' + app + '.webmanifest';
  const previous = $('.tabs a[aria-current]')?.getBoundingClientRect();
  const keyboardNav = document.activeElement?.matches('.tabs a:focus-visible');
  if (reuse) {
    const current = $('.tabs a[aria-current]');
    const next = $('[data-nav="' + app + '"]');
    current.removeAttribute('aria-current');
    next.setAttribute('aria-current', 'page');
    next.prepend($('.selection-cue', current));
    $('.rail-help').outerHTML = helpLink(app, 'rail');
    $('#panel').scrollTop = 0;
  } else root.innerHTML = shell();
  renderScreen();
  moveSelection(previous);
  if (reuse && app !== from && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const keys = Object.keys(products);
    const offset = Math.sign(keys.indexOf(app) - keys.indexOf(from)) * 9;
    const axis = matchMedia('(min-width:1000px)').matches ? 'Y' : 'X';
    $('#panel').firstElementChild?.animate?.(
      [
        { transform: 'translate' + axis + '(' + offset + 'px)', opacity: 0.72 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 165, easing: 'cubic-bezier(.16,.76,.35,1)' }
    );
  }
  if (keyboardNav) $('.tabs a[aria-current]')?.focus({ preventScroll: true });
  updateOtherSpaces();
  listen();
  if (reuse) displayCalls();
  if (!reuse || app === 'calls') refreshCalls().catch(report);
  if (app === 'chat' && S.space) await loadMessages();
  if (seq !== turn) return;
  if (detail?.type === 'file') fileDetail(detail.id);
  else if (detail?.type === 'event') eventDetail(detail.id);
}
function report(err) {
  if (err?.name === 'AbortError') return;
  console.warn(err?.message || err);
  notify(err?.message || tr('Please try again.'));
}
async function enter() {
  const target = S.target;
  S.target = null;
  S.invite = '';
  await loadIdentity();
  saved.set('browser-account', String(S.user.id));
  await go(target?.app || 'spaces', target?.sid || 0, target?.rid || 0, true, target?.detail);
  if (target?.panel === 'settings') settings();
  if (target?.panel === 'search' && S.space) openLens();
  if (S.afterLoginConnect) {
    S.afterLoginConnect = false;
    if (!isOwner() || S.space?.peer) {
      const managed = S.spaces.find((s) => !s.peer && s.owner === S.user.id);
      if (managed) await go('spaces', managed.id, 0, true);
    }
    if (isOwner() && !S.space?.peer) await connectionsPanel();
    else notify(tr('Only a group owner can manage integrations.'));
  }
  if (S.afterLoginInvite) {
    S.afterLoginInvite = false;
    if (!isOwner() || S.space?.peer) {
      const managed = S.spaces.find((s) => !s.peer && s.owner === S.user.id);
      if (managed) await go('spaces', managed.id, 0, true);
    }
    if (isOwner() && !S.space.peer) await invite();
  }
}
async function route() {
  const app = location.pathname.slice(1) || 'home';
  const params = new URLSearchParams(location.search);
  const sid = Number(params.get('space')),
    rid = Number(params.get('room'));
  const detail = ['file', 'event'].map((type) => ({ type, id: Number(params.get(type)) })).find((o) => o.id);
  if (app === 'join') {
    S.invite = location.hash.slice(1);
    history.replaceState({}, '', '/join');
    if (S.user) await go('spaces', sid, rid, true);
    else landing();
    if (S.invite) {
      try {
        await previewInvite(S.invite);
      } catch (error) {
        if (error.code === 404 && S.user) {
          S.invite = '';
          await go('spaces', 0, 0, true);
          notify(tr('This invitation has already been used or expired.'));
        } else
          invitationFailed(
            error.code === 404
              ? tr('This invite was used or expired. Ask the host for a new one.')
              : error.message,
            !S.info.needsSetup
          );
      }
    } else join();
    return;
  }
  if (app === 'wifi' && S.user && S.info.localDesktop && S.user.id === 1) {
    await go('spaces', sid, rid, true);
    shareSettings();
    return;
  }
  if (app === 'invite') {
    if (S.user) {
      const managed = S.spaces.filter((s) => !s.peer && s.owner === S.user.id);
      const previous = Number(saved.get('current:' + S.user.id));
      const chosen = managed.find((s) => s.id === (sid || previous)) || managed[0];
      await go('spaces', chosen?.id || sid, rid, true);
      if (isOwner() && !S.space?.peer) await invite();
      else notify(tr('Only a space owner can invite someone.'));
    } else {
      S.afterLoginInvite = true;
      landing();
      account(S.info.needsSetup ? 'setup' : 'login');
    }
    return;
  }
  if (app === 'guide') {
    landing();
    guide();
    return;
  }
  if (app === 'settings' || app === 'search') {
    const view = S.user ? saved.get('last-app:' + S.user.id, 'spaces') : 'spaces';
    if (S.user) {
      await go(view, sid, rid, true);
      if (app === 'settings') settings();
      else if (S.space) openLens();
      return;
    }
    S.target = { app: view, sid, rid, panel: app };
  }
  if (app === 'integrations') {
    if (S.user) {
      const owned = S.spaces.filter((sp) => !sp.peer && sp.owner === S.user.id);
      const preferred = sid || Number(saved.get('current:' + S.user.id));
      const selected = owned.find((sp) => sp.id === preferred) || owned[0];
      await go('spaces', selected?.id || sid, rid, true);
      if (selected) await connectionsPanel();
      else notify(tr('Only a group owner can manage integrations.'));
      return;
    }
    S.afterLoginConnect = true;
  }
  if (!S.user) {
    landing();
    if (Object.hasOwn(products, app)) S.target = { app, sid, rid, detail };
    if (app !== 'home') {
      if (S.info.demo) {
        await post('/demo');
        await enter();
      } else account(S.info.needsSetup ? 'setup' : 'login');
    }
  } else
    await go(
      app === 'home' && !history.state?.landing ? saved.get('last-app:' + S.user.id, 'spaces') : app,
      sid,
      rid,
      true,
      detail
    );
}
async function start() {
  try {
    S.info = await api('/status');
    if (S.info.signedIn)
      try {
        await loadIdentity();
      } catch (err) {
        if (err.code !== 401) throw err;
      }
    await route();
    if ('serviceWorker' in navigator && window.isSecureContext)
      navigator.serviceWorker.register('/sw.js').catch(() => {});
  } catch (err) {
    if ($('.landing') || $('#panel')) {
      report(err);
      return;
    }
    root.innerHTML = blank(
      'globe',
      tr('Can’t reach Corona'),
      tr('Check your server connection. Your account lives on that server.'),
      button('retry', tr('Try again'), 'arrow')
    );
    try {
      const cached = await window.caches?.match('/docs');
      if (cached?.headers.get('X-Corona-Document') === 'guide' && !S.info.version) {
        const open = document.createElement('a');
        open.href = '/docs#' + lang + '/start';
        open.className = 'offline-manual';
        open.textContent = lang === 'ru' ? 'Открыть справку без интернета' : 'Open offline guide';
        root.append(open);
      }
    } catch {}
  }
}
const actions = {
  ...connectionActions,
  language: changeLanguage,
  lens: openLens,
  'lens-upload': () => {
    closeModal();
    $('#upload').click();
  },
  ...callActions,
  'open-product': async (app) => {
    if (S.user) {
      await go(app);
      return;
    }
    S.target = { app, sid: 0, rid: 0 };
    if (S.info.demo) {
      await post('/demo');
      await enter();
    } else account(S.info.needsSetup ? 'setup' : 'login');
  },
  ...chatActions,
  ...libraryActions,
  close: closeModal,
  retry: () => location.reload(),
  guide,
  setup: () => account('setup'),
  login: () => account('login'),
  join,
  open: () => go('spaces'),
  demo: async () => {
    await post('/demo');
    await enter();
  },
  alerts: toggleAlerts,
  switch: switcher,
  'switch-to': (id) => go(S.app, id),
  settings,
  'server-usage': serverUsage,
  members: manage,
  invite,
  'invite-register': (id) => account('register', id),
  'invite-login': (id) => account('login', id),
  'new-space': () => groupForm(false),
  'edit-space': () => groupForm(true),
  welcome,
  'wifi-invite': () => setSharing(true, true),
  'wifi-stop': () => setSharing(false),
  'wifi-enable': () => setSharing(true),
  'wifi-settings': shareSettings,
  'start-lan': startLocalNetwork,
  'show-pair': showPair,
  'copy-pair': (_, el) => copy(S.nearby, el),
  direct: async (id) => {
    const result = await post(base() + '/direct', { user: id });
    await loadIdentity();
    await go('chat', result.id);
  },
  'pause-direct': async () => {
    await post(base() + '/pause', { paused: !S.space.pausedByMe });
    closeModal();
    await refreshSpace();
  },
  'direct-space': (id) => go('chat', id),
  revoke: () =>
    confirmAction(
      tr('Revoke invites?'),
      tr('All unused links for this space will stop working.'),
      tr('Revoke'),
      'confirm-revoke'
    ),
  'confirm-revoke': async () => {
    await api(base() + '/invites', 'DELETE');
    closeModal();
    notify(tr('Invitations revoked'));
  },
  remove: (id) =>
    confirmAction(
      tr('Remove') + ' ' + person(id).name + '?',
      tr('They will lose access. Their messages and files will stay in this space.'),
      tr('Remove'),
      'confirm-remove',
      id
    ),
  leave: () =>
    confirmAction(
      tr('Leave this space?'),
      tr('You’ll need another invitation to get back in. Your messages and files will stay here.'),
      tr('Leave'),
      'confirm-remove',
      S.user.id
    ),
  'confirm-remove': async (id) => {
    await api(base() + '/members/' + id, 'DELETE');
    closeModal();
    await loadIdentity();
    await go('spaces', S.sid, 0, true);
  },
  accept: async () => {
    const { id } = await post('/join', { invite: S.invite });
    S.invite = '';
    await loadIdentity();
    await go('spaces', id);
  },
  rename: () =>
    show(
      tr('Display name'),
      form('rename', field(tr('Name'), 'name', { value: S.user.name, max: 48 }), tr('Save changes'))
    ),
  password: () =>
    show(
      tr('Change password'),
      form(
        'password',
        field(tr('Current password'), 'current', { type: 'password', max: 512, auto: 'current-password' }) +
          passField(true) +
          `<p class="hint">${tr('This signs out other devices and revokes your integrations.')}</p>`,
        tr('Update password')
      )
    ),
  logout: async () => {
    await post('/logout');
    disconnect();
    saved.set('browser-account', null);
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith('corona:draft.' + S.user.id + '.'))
        .forEach((k) => localStorage.removeItem(k));
    } catch {}
    location.replace('/');
  },
};
const forms = {
  ...connectionForms,
  register: async (data, formNode) => {
    if (!data.handle) data.handle = handleSuggestion(data.name);
    if (!data.handle) {
      formNode.showHandle?.();
      throw Error(tr('Choose a username to sign in later.'));
    }
    try {
      await post('/register', data);
    } catch (error) {
      if (error.code === 409 || error.message.includes('handle')) formNode.showHandle?.();
      throw error;
    }
    await enter();
  },
  login: async (data) => {
    await post('/login', data);
    if (data.invite) {
      try {
        const joined = await post('/join', { invite: data.invite });
        S.target = { app: 'spaces', sid: joined.id };
      } catch (e) {
        notify(e.message);
      }
    }
    await enter();
  },
  preview: routeInvite,
  rename: async (data) => {
    await api('/me', 'PATCH', data);
    await loadIdentity();
    await go(S.app, S.sid, S.rid, true);
    notify(tr('Name saved'));
  },
  password: async (data) => {
    await post('/password', data);
    closeModal();
    notify(tr('Password changed'));
  },
  'new-space': async (data) => {
    data.color = Number(data.color);
    const { id } = await post('/spaces', data);
    await loadIdentity();
    await go('spaces', id);
  },
  'edit-space': async (data) => {
    data.color = Number(data.color);
    await api(base(), 'PATCH', data);
    await loadIdentity();
    await go('spaces', S.sid, 0, true);
  },
  'new-room': async (data) => {
    const { id } = await post(base() + '/rooms', data);
    await go('chat', S.sid, id);
  },
  message: (_, f) => sendMessage(f),
  'edit-message': async (data, f) => {
    await api(base() + '/messages/' + f.dataset.id, 'PATCH', data);
    closeModal();
    await loadMessages('refresh');
  },
  'search-chat': async (data) => {
    S.query = data.query.trim();
    await loadMessages();
  },
  event: async (data, f) => {
    const id = Number(f.dataset.id);
    data.start = new Date(data.start).getTime();
    data.end = new Date(data.end).getTime();
    data.room = Number(data.room || 0);
    if (data.end <= data.start) throw Error(tr('Choose an end after the start.'));
    const result = await api(base() + '/events' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', data);
    closeModal();
    await refreshSpace();
    eventDetail(result.id);
    notify(id ? tr('Event updated') : tr('Event added to Chat and Events'));
  },
};
document.addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    const app = nav.dataset.nav;
    if (nav.hasAttribute('aria-current') && S.app === app && !modal.open) {
      if (app === 'chat') $('.composer textarea')?.focus({ preventScroll: true });
      else $('#panel')?.scrollTo({ top: 0 });
      return;
    }
    const finish = indicateWait(nav);
    try {
      await go(app);
      if (app === 'home') history.replaceState({ landing: true }, '', '/');
    } catch (err) {
      report(err);
    } finally {
      finish();
    }
    return;
  }
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const action = actions[el.dataset.action];
  if (!action) return;
  const value = el.dataset.id || '';
  const id = ['invite-register', 'invite-login', 'open-product'].includes(el.dataset.action)
    ? value
    : Number(value) || 0;
  let finish;
  try {
    const result = action(id, el);
    if (result?.then) {
      el.disabled = true;
      el.setAttribute('aria-busy', 'true');
      finish = indicateWait(el);
      await result;
    }
  } catch (err) {
    report(err);
  } finally {
    finish?.();
    el.removeAttribute('aria-busy');
    el.disabled = false;
  }
});
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (!f.dataset.form) return;
  e.preventDefault();
  if (f.dataset.busy) return;
  const feedback = $('.feedback', f);
  if (feedback) feedback.textContent = '';
  const btn = $('button:not([type=button])', f);
  f.dataset.busy = '1';
  if (btn) {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
  }
  const finish = indicateWait(btn);
  try {
    await forms[f.dataset.form](Object.fromEntries(new FormData(f)), f);
  } catch (err) {
    if (feedback && f.isConnected) feedback.textContent = err.message;
    else report(err);
  } finally {
    finish();
    btn?.removeAttribute('aria-busy');
    delete f.dataset.busy;
    if (btn)
      btn.disabled = f.classList.contains('join-form')
        ? !f.elements.invite.value.trim()
        : f.dataset.form === 'message'
          ? !f.elements.text.value.trim()
          : false;
  }
});
document.addEventListener('input', (e) => {
  if (e.target.matches('.composer textarea')) {
    saved.set(draftKey(), e.target.value);
    resizeComposer();
  }
  if (e.target.id === 'file-search') {
    S.filter = e.target.value;
    renderFiles();
  }
  if (e.target.matches('[data-form="event"] [name="start"]')) {
    const end = e.target.form.elements.end;
    if (end.value <= e.target.value) end.value = datetime(new Date(e.target.value).getTime() + 3600000);
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'sort') {
    S.order = e.target.value;
    renderFiles();
  }
  if (e.target.id === 'upload') {
    uploadFiles([...e.target.files]).catch(report);
    e.target.value = '';
  }
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || liveWindow?.open) return;
  if (
    e.key === '?' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.target.closest('input,textarea,select,[contenteditable]')
  ) {
    const link = modal.open ? $('.topic-link', modal) : $('.rail-help');
    if (link) {
      e.preventDefault();
      link.click();
    }
    return;
  }
  if (
    e.key === 'Escape' &&
    !modal.open &&
    S.app === 'chat' &&
    S.reply &&
    e.target.matches('.composer textarea')
  ) {
    e.preventDefault();
    chatActions['cancel-reply']();
    return;
  }
  if (e.key === 'Escape' && !modal.open && $('.landing.auth-page')) {
    welcome();
    return;
  }
  if (
    e.target.matches('.composer textarea') &&
    e.key === 'Enter' &&
    !e.shiftKey &&
    !matchMedia('(pointer:coarse)').matches
  ) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
  if (e.key === 'Escape' && !modal.open && S.app === 'chat' && !$('#searchbar')?.hidden)
    chatActions['clear-search']().catch(report);
});
document.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) {
    e.preventDefault();
    if (S.app === 'drive') root.classList.add('dropping');
  }
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) root.classList.remove('dropping');
});
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  root.classList.remove('dropping');
  const file = e.dataTransfer?.files?.[0];
  if (file?.name?.toLowerCase().endsWith('.corona') && (!S.user || $('.join-form') || S.app === 'spaces')) {
    try {
      if (file.size > 8192) throw Error(incomplete);
      const value = cleanInvite(await file.text());
      if (!value.startsWith('corona://')) throw Error(incomplete);
      if (!$('.join-form')) join();
      $('.join-form')?.receiveCode?.(value);
    } catch (error) {
      report(error);
    }
    return;
  }
  if (!modal.open && ['drive', 'chat'].includes(S.app)) uploadFiles([...e.dataTransfer.files]).catch(report);
});
window.addEventListener('storage', (e) => {
  if (e.key === 'corona:browser-account' && S.user && e.newValue !== String(S.user.id)) {
    disconnect();
    location.replace('/');
  }
});
window.onpopstate = () => route().catch(report);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.user && S.app !== 'home') reconnect();
});
start();
