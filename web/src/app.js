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
  fileKind: 'all',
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
  if (modal.matches('.voice-recorder[open]') && (S.space?.paused || !room())) closeModal();
  releaseStaleVideos();
  S.spaces = S.spaces.map((sp) => (sp.id === S.sid ? S.space : sp));
  freshUntil = performance.now() + 30000;
}
function disconnect() {
  if (modal.matches('.voice-recorder[open]')) closeModal();
  releaseStaleVideos(true);
  stopVoiceNotes();
  clearReactionRequests();
  cancelNavigation();
  uploading?.abort();
  uploading = null;
  for (const vote of votesInFlight.values()) vote.controller.abort();
  votesInFlight.clear();
  workspaces.clear();
  recentConversation = null;
  temporaryDrafts.clear();
  outgoing.clear();
  appliedIdentity = ++identityTurn;
  ++turn;
  ++snapshotTurn;
  ++historyTurn;
  clearCallAlerts();
  callsVersion++;
  activeCalls = [];
  missedCalls = [];
  ignoreCalls.clear();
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
let identityTurn = 0,
  appliedIdentity = 0;
async function loadIdentity(signal) {
  const request = ++identityTurn;
  const data = await api('/me', 'GET', undefined, { signal });
  if (request < appliedIdentity) return;
  appliedIdentity = request;
  if (S.user && S.user.id !== data.user.id) {
    disconnect();
    location.replace('/');
    throw new DOMException('Account changed', 'AbortError');
  }
  const available = new Set(data.spaces.map((space) => space.id));
  for (const space of S.spaces) if (!available.has(space.id)) forgetWorkspace(data.user.id, space.id);
  S.user = data.user;
  S.canViewUsage = data.serverUsage === true;
  S.spaces = data.spaces;
  S.nearby = data.nearby || '';
}
function listen() {
  if (stream || !S.user) return;
  let connected = false;
  stream = new EventSource(apiRoot + '/watch');
  stream.onerror = () => {
    freshUntil = 0;
    recentConversation = null;
    network(false);
  };
  stream.onmessage = (event) => {
    const update = JSON.parse(event.data);
    network(true);
    if (update.kind === 'ready') {
      if (connected) reconnect();
      else refreshCalls().catch(report);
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
    if (update.kind === 'ring' && update.endedInvite && activeInvite?.id === update.endedInvite)
      clearCallAlerts();
    if (update.kind === 'call' || update.kind === 'ring') {
      refreshCalls().catch(report);
      return;
    }
    if (update.space === S.sid && update.kind !== 'message') recentConversation = null;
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
      if (update.reaction) {
        refreshReaction(update.id).catch(report);
        return;
      }
      if (S.reply?.id === update.id) {
        S.reply = { id: update.id, state: 'checking' };
        showReply();
      }
      loadMessages('refresh').catch(report);
      return;
    }
    freshUntil = 0;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshSpace().catch(report), 85);
  };
}
function updateOtherSpaces() {
  $('#switch-options')?.refresh?.();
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
    refreshCalls().catch(report);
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
  const view = turn,
    previousRoom = S.rid;
  await snapshot();
  if (view !== turn || !$('#panel') || !S.space) return;
  if (S.app === 'chat' && previousRoom !== S.rid) {
    await go('chat', S.sid, S.rid, true);
    return;
  }
  const pendingInvite = $('.delivery', modal);
  if (pendingInvite?.checkAcceptance) pendingInvite.checkAcceptance();
  const tab = $('[data-nav="chat"]');
  if (tab) {
    $('.unread', tab)?.remove();
    tab.insertAdjacentHTML('beforeend', statusBadge(S.space.unread));
  }
  if ($('.top-actions > .switch')) $('.top-actions > .switch').innerHTML = spaceCaption(S.space);
  if (S.app === 'chat') {
    updateChatTitle();
    $('#room-list').innerHTML = S.rooms.map(channelLink).join('');
    const details = $('.chat-context', modal);
    if (modal.open && details) replaceContent(details, contextPanel());
    applyPause();
    await loadMessages('refresh');
  } else if (S.app === 'drive') renderFiles();
  else if (S.app === 'events') renderEvents();
  else if (S.app === 'calls') refreshCalls().catch(report);
  else renderScreen();
  updateOtherSpaces();
  const shown = $('.event-detail', modal);
  if (modal.open && shown && turn === view) eventDetail(Number(shown.dataset.event), true);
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
  callStrip?.place();
  if (S.app === 'spaces') {
    if (prev && orbit) {
      $('.orbit', panel).replaceWith(prev);
    } else mountRing({ scale: 0.65, fps: 24, compact: true });
  }
  if (S.app === 'calls') {
    drawWaves();
    displayCalls();
  }
  if (S.app === 'drive') renderFiles();
  if (S.app === 'events') renderEvents();
  if (S.app === 'chat') {
    const resetBar = fitChatHeader();
    const stopReading = watchConversation($('#log'));
    stopWatchingChat = () => {
      resetBar();
      stopReading();
    };
    showReply();
    resizeComposer();
    applyPause();
    if (S.messages.length) {
      showMessages();
      restoreReading($('#log'), workspaceContext().reading?.get(S.rid));
    }
  }
}
function moveSelection(previous) {
  const next = $('.tabs a[aria-current]');
  const mark = next && $('.selection-cue', next);
  if (!mark) return;
  for (const animation of mark.getAnimations()) animation.cancel();
  if (!previous || !sheetMotion.moves()) return;
  const target = mark.getBoundingClientRect(),
    vertical = matchMedia('(min-width:1000px)').matches;
  const delta = vertical ? previous.top - target.top : previous.left - target.left;
  if (Math.abs(delta) < 3 || Math.abs(delta) > (vertical ? innerHeight : innerWidth)) return;
  const key = vertical ? 'translateY' : 'translateX';
  mark.animate(
    [
      { transform: key + '(' + delta + 'px)', opacity: 0.8 },
      { transform: 'none', opacity: 1 },
    ],
    {
      duration: 169,
      easing: sheetMotion.ease,
    }
  );
}
async function go(app, sid = S.sid, rid = 0, replace = false, detail = null) {
  if (modal.matches('.voice-recorder[open]')) closeModal();
  cancelNavigation();
  const choice = navigationRevision;
  if (app === 'home' || !S.user) {
    rememberWorkspace();
    ++turn;
    ++historyTurn;
    ++snapshotTurn;
    disconnectSound();
    waveMotion?.stop();
    closeModal();
    clearCallAlerts();
    stopWatchingChat?.();
    stopWatchingChat = null;
    orbit?.destroy();
    orbit = null;
    S.app = 'home';
    recentConversation = null;
    S.messages = [];
    S.reply = null;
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
  const switchRoom = app === 'chat' && rid && S.rid !== rid;
  // Show a new timeline only after the history arrives. A live, cached
  // conversation can still return immediately, at the same reading anchor.
  const coldChat = app === 'chat' && S.app !== 'chat' && recentConversation?.room !== draftKey();
  const destination =
    target && (!reuse || switchRoom || coldChat)
      ? await fetchWorkspace(target, rid, app, reuse)
      : reuse
        ? { data: S, room: preferredRoom(S, target, rid) }
        : { data: { space: null, members: [], rooms: [], events: [], responses: [], files: [] }, room: 0 };
  if (!destination || choice !== navigationRevision) return;
  return presentWorkspace({ app, target, destination, rid, replace, detail, reuse, choice });
}

async function presentWorkspace({ app, target, destination, rid, replace, detail, reuse, choice }) {
  const { data, first } = destination;
  rememberWorkspace();
  const seq = ++turn;
  ++historyTurn;
  ++snapshotTurn;
  disconnectSound();
  waveMotion?.stop();
  closeModal();
  orbit?.destroy();
  orbit = null;
  const from = S.app;
  const changedSpace = S.sid && S.sid !== target && from !== 'home';
  if (S.sid && S.sid !== target && S.spaces.some((space) => space.id === S.sid))
    saved.set('previous:' + S.user.id, String(S.sid));
  S.sid = target;
  S.app = app;
  if (!reuse) activeCalls = [];
  document.documentElement.dataset.app = app;
  S.rid = destination.room;
  if (S.sid && S.rid) saved.set('room:' + S.user.id + ':' + S.sid, String(S.rid));
  if (S.sid) saved.set('last-app:' + S.user.id, app);
  S.query = '';
  S.messages = [];
  S.more = false;
  S.reply = null;
  if (!reuse) recentConversation = null;
  if (first) {
    S.messages = first.messages;
    S.more = first.more;
  } else if (app === 'chat' && recentConversation?.room === draftKey()) {
    S.messages = recentConversation.messages;
    S.more = recentConversation.more;
    recentConversation = null;
  }
  const scroll = restoreWorkspace();
  if (app === 'calls' && rid && rid === S.rid) workspaceContext().callRoom = rid;
  if (!reuse) adoptSpace(data);
  if (S.sid) saved.set('current:' + S.user.id, String(S.sid));
  const url = new URL('/' + app, location.origin);
  if (S.sid) url.searchParams.set('space', S.sid);
  if (app === 'chat' && S.rid) url.searchParams.set('room', S.rid);
  if (detail) url.searchParams.set(detail.type, detail.id);
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  document.title = products[app] + (S.space ? ' · ' + S.space.name : '') + ' · Corona';
  $('link[rel=manifest]').href = '/' + app + '.webmanifest';
  const previous = $('.tabs .selection-cue')?.getBoundingClientRect();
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
  if (scroll) $('#panel').scrollTop = scroll;
  moveSelection(previous);
  if (changedSpace || (reuse && app !== from)) revealPanel(from, app, changedSpace);
  if (keyboardNav) $('.tabs a[aria-current]')?.focus({ preventScroll: true });
  updateOtherSpaces();
  listen();
  if (reuse) displayCalls();
  if (!reuse || app === 'calls') refreshCalls().catch(report);
  const sheet = dialogRevision;
  if (first) {
    if (!first.messages.length) showMessages();
    reconcileReply();
    if ($('#log').scrollTop > -8) markRead();
  } else if (app === 'chat' && S.space) await loadMessages('return');
  if (seq !== turn || choice !== navigationRevision || sheet !== dialogRevision) return;
  if (detail?.type === 'file') fileDetail(detail.id);
  else if (detail?.type === 'event') eventDetail(detail.id);
  return seq;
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
  if (alertOn() && !window.coronaDesktop)
    navigator.serviceWorker
      .getRegistration()
      .then(syncPush)
      .catch(() => {});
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
      navigator.serviceWorker
        .register('/sw.js')
        .then(syncPush)
        .catch(() => {});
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
  ...voiceActions,
  ...connectionActions,
  language: changeLanguage,
  lens: openLens,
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
  'ring-sound': toggleRinging,
  switch: (id, button) => switcher(button?.classList.contains('room-title')),
  'switch-server': () => window.coronaDesktop?.switchServer(),
  'switch-to': switchTo,
  'retry-switch': (id, el) => (el.dataset.room ? go('chat', id, Number(el.dataset.room)) : switchTo(id)),
  'cancel-switch': () => {
    cancelNavigation();
    $('.space-filter input')?.focus({ preventScroll: true });
  },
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
  direct: openDirect,
  'pause-direct': async () => {
    const current = trackView();
    await post(base() + '/pause', { paused: !S.space.pausedByMe });
    if (!current()) return;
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
    const current = trackView();
    await api(base() + '/invites', 'DELETE');
    if (!current()) return;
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
    const current = trackView();
    await api(base() + '/members/' + id, 'DELETE');
    await loadIdentity();
    if (!current()) return;
    await go('spaces', S.sid, 0, true);
  },
  accept: async () => {
    const current = trackView(),
      invite = S.invite;
    const { id } = await post('/join', { invite });
    if (S.invite === invite) S.invite = '';
    await loadIdentity();
    if (!current()) return;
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
  logout: () => {
    if (!hasDrafts(S.user.id)) return actions['confirm-logout']();
    confirmAction(
      tr('Sign out?'),
      tr('Signing out clears your drafts on this device.'),
      tr('Sign out'),
      'confirm-logout'
    );
  },
  'confirm-logout': async () => {
    await post('/logout');
    disconnect();
    saved.set(alertKey(), null);
    if (window.coronaDesktop) await window.coronaDesktop.alerts(false).catch(() => {});
    await forgetPush();
    saved.set('browser-account', null);
    forgetDrafts(S.user.id);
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
    const current = trackView();
    await api('/me', 'PATCH', data);
    await loadIdentity();
    if (!current()) return;
    await go(S.app, S.sid, S.rid, true);
    notify(tr('Name saved'));
  },
  password: async (data) => {
    const current = trackView();
    await post('/password', data);
    if (!current()) return;
    closeModal();
    notify(tr('Password changed'));
  },
  'new-space': async (data) => {
    const current = trackView();
    data.color = Number(data.color);
    const { id } = await post('/spaces', data);
    await loadIdentity();
    if (!current()) return;
    await go('spaces', id);
  },
  'edit-space': async (data) => {
    const current = trackView();
    data.color = Number(data.color);
    await api(base(), 'PATCH', data);
    await loadIdentity();
    if (!current()) return;
    await go('spaces', S.sid, 0, true);
  },
  'new-room': async (data) => {
    const current = trackView();
    const { id } = await post(base() + '/rooms', data);
    if (!current()) return;
    await go('chat', S.sid, id);
  },
  message: (_, f) => (editingMessage(f) ? saveMessageEdit(f) : sendMessage(f)),
  'search-chat': async (data) => {
    S.query = data.query.trim();
    await loadMessages();
  },
  event: async (data, f) => {
    const current = trackView();
    const id = Number(f.dataset.id);
    data.start = new Date(data.start).getTime();
    data.end = new Date(data.end).getTime();
    data.room = Number(data.room || 0);
    if (data.end <= data.start) throw Error(tr('Choose an end after the start.'));
    const result = await api(base() + '/events' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', data);
    if (!current()) return;
    closeModal();
    const here = trackView();
    await refreshSpace();
    if (!here()) return;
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
      cancelNavigation();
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
  if (pendingNavigation?.panel?.contains(el)) return;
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
  if (f.dataset.busy || pendingNavigation?.panel?.contains(f)) return;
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
    if (f.dataset.form === 'message') updateSendButton();
    else if (btn) btn.disabled = f.classList.contains('join-form') && !f.elements.invite.value.trim();
  }
});
document.addEventListener('input', (e) => {
  if (e.target.matches('.composer textarea')) {
    rememberDraft();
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
    const destination = e.target.dataset.destination;
    delete e.target.dataset.destination;
    if (
      destination &&
      (pendingNavigation || liveWindow?.open || modal.open || destination !== uploadDestination())
    )
      notify(tr('The destination changed. Choose the file again.'));
    else previewAttachments([...e.target.files]);
    e.target.value = '';
  }
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || liveWindow?.open) return;
  const tab = e.target.closest?.('.tabs a[data-nav]');
  if (tab && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    const tabs = $$('.tabs a[data-nav]');
    const index = tabs.indexOf(tab);
    const next = {
      ArrowLeft: tabs.at(index - 1),
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    };
    if (Object.hasOwn(next, e.key)) {
      e.preventDefault();
      next[e.key].focus({ preventScroll: true });
      if (!next[e.key].hasAttribute('aria-current')) next[e.key].click();
      return;
    }
  }
  if (e.key === 'Escape' && !modal.open && pendingNavigation?.panel) {
    e.preventDefault();
    cancelNavigation();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k' && S.user && !modal.open) {
    e.preventDefault();
    switcher();
    return;
  }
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
  if (!modal.open && e.target.matches('.composer textarea')) {
    const form = e.target.form;
    if (e.key === 'Escape' && editingMessage(form)) {
      e.preventDefault();
      finishMessageEdit(form);
      return;
    }
    if (
      e.key === 'ArrowUp' &&
      !form.elements.text.value &&
      !S.reply &&
      !editingMessage(form) &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const last = S.messages.findLast(mayEditMessage);
      if (last) {
        e.preventDefault();
        startMessageEdit(last.id);
      }
      return;
    }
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
    if (!modal.open && !liveWindow?.open && !pendingNavigation && S.app === 'drive')
      root.classList.add('dropping');
  }
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) root.classList.remove('dropping');
});
document.addEventListener('drop', async (e) => {
  root.classList.remove('dropping');
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (pendingNavigation || liveWindow?.open || !e.dataTransfer?.files?.length) return;
  const file = e.dataTransfer?.files?.[0];
  if (file?.name?.toLowerCase().endsWith('.corona') && (!S.user || $('.join-form') || S.app === 'spaces')) {
    try {
      if (file.size > 8192) throw Error(incomplete);
      const current = trackView();
      const value = cleanInvite(await file.text());
      if (!current()) return;
      if (!value.startsWith('corona://')) throw Error(incomplete);
      if (!$('.join-form')) join();
      $('.join-form')?.receiveCode?.(value);
    } catch (error) {
      report(error);
    }
    return;
  }
  if (!modal.open && ['drive', 'chat'].includes(S.app)) previewAttachments([...e.dataTransfer.files]);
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
