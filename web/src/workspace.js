'use strict';

// Keep the room name next to its space when the phone has room for only
// one bar. Move the real call controls, including any running return strip.
function fitChatHeader() {
  const narrow = matchMedia('(max-width:780px)');
  const bar = $('.conversation .chat-head');
  const actions = $('.top-actions');
  const toggle = $('.switch', actions);
  const title = $('.room-title', bar);
  const conversation = bar.parentElement;
  const space = S.sid;
  const restore = () => {
    if (bar.parentElement !== actions) return;
    if (S.sid === space && S.space) toggle.innerHTML = spaceCaption(S.space);
    bar.replaceWith(toggle);
  };
  const place = () => {
    if (narrow.matches) {
      toggle.replaceWith(bar);
      title.classList.add('switch');
      title.dataset.action = 'switch';
      title.title = tr('Switch space');
      title.setAttribute('aria-haspopup', 'dialog');
      title.setAttribute('aria-keyshortcuts', toggle.getAttribute('aria-keyshortcuts'));
    } else if (bar.parentElement === actions) {
      restore();
      conversation.prepend(bar);
      title.classList.remove('switch');
      title.dataset.action = 'rooms';
      title.removeAttribute('title');
      title.removeAttribute('aria-keyshortcuts');
    }
    updateChatTitle();
    updateOtherSpaces();
  };
  place();
  narrow.addEventListener('change', place);
  return () => {
    narrow.removeEventListener('change', place);
    restore();
  };
}
function updateChatTitle() {
  const title = $('.chat-head .room-title');
  if (!title || !room()) return;
  const name = esc(S.space.name),
    channel = esc(room().name);
  const peer = S.space.peer ? avatar({ id: S.space.peer, name: S.space.name }, 39) : '';
  title.innerHTML = title.classList.contains('switch')
    ? `${peer}<span class="room-copy"><b class="trim">${name}</b>${S.space.peer ? '' : `<small class="trim">#${channel}</small>`}</span>${icon('down', 15)}`
    : `${icon(S.space.peer ? 'lock' : 'hash')}<span class="trim">${S.space.peer ? name : channel}</span>${icon('down', 15)}`;
}

// Keep browsing context in this window only. A search on another account or
// in another space must not change this workspace or expose its search terms.
const workspaces = new Map();
let recentConversation;
const workspaceKey = () => S.user.id + ':' + S.sid;
function workspaceContext() {
  const key = workspaceKey();
  if (!workspaces.has(key)) workspaces.set(key, { positions: {} });
  return workspaces.get(key);
}

function rememberWorkspace() {
  const panel = $('#panel');
  if (!S.user || !S.sid || !panel || !S.spaces.some((space) => space.id === S.sid)) return;
  const context = workspaceContext();
  context.positions[S.app] = panel.scrollTop;
  const log = $('#log', panel);
  if (log && !S.query && S.messages.length) {
    context.reading ??= new Map();
    context.reading.set(S.rid, readingPosition(log));
    // Keep at most the last visible conversation, for a quick round-trip
    // between tabs. Never put message contents into persistent storage.
    recentConversation = { room: draftKey(), messages: S.messages, more: S.more };
  }
  const { filter, fileKind, order, view, past, selectedDate } = S;
  Object.assign(context, { filter, fileKind, order, view, past, selectedDate, month: S.month.getTime() });
}
function readingPosition(log) {
  if (log.scrollTop > -8) return null;
  const top = log.getBoundingClientRect().top;
  for (const row of $$('.message', log)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { id: row.dataset.msg, offset: rect.top - top };
  }
  return null;
}
function restoreReading(log, anchor) {
  if (!anchor) return;
  const row = $('[data-msg="' + anchor.id + '"]', log);
  if (row) log.scrollTop += row.getBoundingClientRect().top - log.getBoundingClientRect().top - anchor.offset;
}

function restoreWorkspace() {
  const previous = workspaces.get(workspaceKey());
  S.filter = previous?.filter ?? '';
  S.fileKind = previous?.fileKind ?? 'all';
  S.order = previous?.order ?? 'latest';
  S.view = previous?.view ?? 'grid';
  S.past = previous?.past ?? false;
  S.selectedDate = previous?.selectedDate ?? 0;
  S.month = new Date(previous?.month ?? Date.now());
  S.month.setDate(1);
  return previous?.positions[S.app] ?? 0;
}

function forgetWorkspace(user, sid) {
  workspaces.delete(user + ':' + sid);
  forgetDrafts(user, sid);
  saved.set('room:' + user + ':' + sid, null);
  if (Number(saved.get('previous:' + user)) === sid) saved.set('previous:' + user, null);
}

// Only commit the destination once its snapshot is ready. Keep the chooser
// alive for cancellation, filtering, retries and a second choice in flight.
let pendingNavigation,
  navigationRevision = 0;

// The indicator retains its live position when the user changes tabs.
let tabFlight;
function finishTabMotion() {
  tabFlight?.cancel();
  tabFlight = null;
}
for (const name of ['pointerdown', 'keydown', 'visibilitychange'])
  document.addEventListener(name, finishTabMotion, true);
window.addEventListener('resize', finishTabMotion);
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
  finishTabMotion();
  for (const animation of $('.selection-cue')?.getAnimations() || []) animation.cancel();
});

function revealSpaces(element) {
  return element.animate(
    [
      { transform: 'scaleX(.88)', opacity: 0.2 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 174, easing: 'cubic-bezier(.19,.85,.25,1)' }
  );
}
function revealPanel(from, app, changedSpace) {
  const panel = $('#panel').firstElementChild;
  if (!panel || !sheetMotion.moves() || liveWindow?.open) return;
  if (changedSpace) {
    tabFlight = revealSpaces(panel);
    return;
  }
  const keys = Object.keys(products);
  const offset = Math.sign(keys.indexOf(from) - keys.indexOf(app)) * 3;
  const axis = matchMedia('(min-width:1000px)').matches ? 'Y' : 'X';
  tabFlight = panel.animate(
    [
      { transform: 'translate' + axis + '(' + offset + 'px)', opacity: 0.55 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 128, easing: sheetMotion.ease }
  );
}

// Check before changing focus, scroll or opening a sheet after a network wait.
// The write itself can still arrive through the event stream in a later view.
function trackView() {
  const screen = turn,
    sheet = dialogRevision,
    choice = navigationRevision;
  return () =>
    screen === turn && sheet === dialogRevision && choice === navigationRevision && !liveWindow?.open;
}

function finishNavigation(change) {
  if (pendingNavigation !== change) return;
  pendingNavigation = null;
  if (change.panel) {
    change.panel.inert = false;
    change.panel.removeAttribute('aria-busy');
    updateSendButton();
  }
  change.status?.replaceChildren();
  if (change.status) change.status.hidden = true;
}

function cancelNavigation() {
  ++navigationRevision;
  finishTabMotion();
  const change = pendingNavigation;
  if (!change) return;
  change.controller.abort();
  finishNavigation(change);
  queueMicrotask(markRead);
}

function preferredRoom(data, id, rid) {
  const last = Number(saved.get('room:' + S.user.id + ':' + id));
  return data.rooms.find((room) => room.id === (rid || last))?.id || data.rooms[0]?.id || 0;
}

function beginNavigation(switching, destination) {
  const controller = new AbortController();
  const panel = $('#panel');
  const dialog = modal.open ? $('.modal-body', modal) : null;
  const status = dialog ? $('.switch-status', dialog) : switching ? $('#navigation-status') : null;
  const change = { controller, panel: switching ? panel : null, status, dialog };
  pendingNavigation = change;
  if (change.panel) {
    panel.inert = true;
    panel.setAttribute('aria-busy', 'true');
    updateSendButton();
  }
  if (status) {
    status.hidden = false;
    status.innerHTML =
      '<div role="status"><span>' +
      esc(tr('Switching to {name}…').replace('{name}', () => destination)) +
      '</span></div>' +
      button('cancel-switch', tr('Cancel'), '', 'bare');
  }
  return change;
}

async function openDirect(id) {
  cancelNavigation();
  const change = beginNavigation(true, person(id).name);
  const { signal } = change.controller;
  try {
    const result = await api(base() + '/direct', 'POST', { user: id }, { signal });
    await loadIdentity(signal);
    signal.throwIfAborted();
    if (!S.spaces.some((space) => space.id === result.id))
      throw Error(tr('This space is no longer available.'));
    finishNavigation(change);
    return go('chat', result.id);
  } finally {
    finishNavigation(change);
  }
}

async function fetchWorkspace(id, rid, app, reuse) {
  const inside = modal.matches('.space-chooser[open]');
  const switching = id !== S.sid || (rid && rid !== S.rid);
  const name = S.spaces.find((space) => space.id === id)?.name || tr('Spaces');
  const destination =
    id === S.sid && rid ? '#' + (S.rooms.find((room) => room.id === rid)?.name || tr('Chat')) : name;
  const change = beginNavigation(switching, destination);
  const { controller, status } = change;
  let failure;
  try {
    const options = { signal: controller.signal };
    const data = reuse ? S : await api('/spaces/' + id, 'GET', undefined, options);
    const room = preferredRoom(data, id, rid);
    if (data.space?.id !== id || (inside && rid && room !== rid))
      throw Error(tr('This space is no longer available.'));
    // Keep the previous room visible until the new conversation is also
    // readable. A closed chooser must cancel either leg of the request.
    const first =
      app === 'chat' && room
        ? await api('/spaces/' + id + '/rooms/' + room + '/messages', 'GET', undefined, options)
        : null;
    controller.signal.throwIfAborted();
    if (!S.spaces.some((space) => space.id === id) || !data.rooms.some((item) => item.id === room))
      throw Error(tr('This space is no longer available.'));
    return { data, first, room };
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    failure = error;
    if (inside && status?.isConnected && error.code !== 401) return null;
    throw error;
  } finally {
    if (pendingNavigation === change) {
      finishNavigation(change);
      if (inside && status?.isConnected && failure && failure.code !== 401) {
        status.hidden = false;
        status.innerHTML =
          '<span role="alert">' +
          esc(tr('Could not open {name}.').replace('{name}', () => destination)) +
          '</span>' +
          button('retry-switch', tr('Retry'), '', 'bare', id);
        if (rid && id === S.sid) $('button', status).dataset.room = rid;
      }
    }
  }
}
