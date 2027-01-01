'use strict';
const room = () => S.rooms.find((r) => r.id === S.rid);
const chatPath = () => base() + '/rooms/' + S.rid;

// Keep the last message visible when the keyboard, reply or draft takes up more
// room. Only follow the bottom if the reader was there before the resize.
function watchConversation(log) {
  const workspace = log.closest('.workspace');
  const viewport = window.visualViewport;
  const events = new AbortController();
  const options = { signal: events.signal };
  watchVoiceNotes(log, events.signal);
  watchVideoNotes(log, events.signal);
  bindReplySwipe(log, events.signal);
  log.addEventListener('keydown', messageMenuKey, options);
  const settle = () => {
    for (const finish of messageMotions.values()) finish();
  };
  events.signal.addEventListener('abort', settle, { once: true });
  reducedChatMotion.addEventListener('change', settle, options);
  document.addEventListener('visibilitychange', settle, options);
  log.addEventListener('wheel', settle, { ...options, passive: true });
  log.addEventListener('touchmove', settle, { ...options, passive: true });
  // A full-screen call or a sheet keeps the document visible to the browser.
  // Resume read receipts only once this log is back in front.
  document.addEventListener('corona-resume', markRead, options);
  modal.addEventListener('close', markRead, options);
  function fitKeyboard() {
    // Safari can shrink just the visual viewport. Keep the controls in place
    // through the blur between touching Send and receiving its click.
    const editing =
      workspace.contains(document.activeElement) &&
      document.activeElement.matches('.composer textarea, #searchbar input');
    const covered = viewport?.scale === 1 && viewport.height + 80 < document.documentElement.clientHeight;
    const fit = covered && (editing || workspace.classList.contains('chat-keyboard'));
    const changed = fit !== workspace.classList.contains('chat-keyboard');
    workspace.classList.toggle('chat-keyboard', fit);
    if (fit) {
      workspace.style.setProperty('--chat-height', viewport.height + 'px');
      workspace.style.setProperty('--chat-offset', viewport.offsetTop + 'px');
    } else {
      workspace.style.removeProperty('--chat-height');
      workspace.style.removeProperty('--chat-offset');
    }
    if (changed) resizeComposer();
  }
  workspace.addEventListener(
    'pointerdown',
    (event) => {
      if (
        event.target.closest('.send-btn, [data-action="cancel-reply"]') &&
        document.activeElement.matches('.composer textarea')
      ) {
        event.preventDefault();
      }
    },
    options
  );
  log.addEventListener(
    'scroll',
    () => {
      if (log.scrollTop > -8) markRead();
    },
    options
  );
  viewport?.addEventListener('resize', fitKeyboard, options);
  viewport?.addEventListener('scroll', fitKeyboard, options);
  workspace.addEventListener('focusin', fitKeyboard, options);
  workspace.addEventListener('focusout', fitKeyboard, options);
  return () => {
    events.abort();
    workspace.classList.remove('chat-keyboard');
    workspace.style.removeProperty('--chat-height');
    workspace.style.removeProperty('--chat-offset');
  };
}

function directList() {
  const list = S.spaces.filter((sp) => sp.peer);
  return (
    (list.length ? `<h3>${tr('Direct')}</h3>` : '') +
    list
      .map(
        (sp) =>
          `<button data-action="direct-space" data-id="${sp.id}" class="channel ${S.sid === sp.id ? 'selected' : ''}">${avatar({ id: sp.peer, name: sp.name }, 27)}<span class="grow trim">${esc(sp.name)}</span>${statusBadge(sp.unread)}</button>`
      )
      .join('')
  );
}
function applyPause() {
  const input = $('.composer');
  if (!input) return;
  input.hidden = !!S.space.paused;
  const paused = $('#paused-chat');
  paused.hidden = !S.space.paused;
  updateSendButton();
  if (S.space.paused)
    paused.textContent = S.space.pausedByMe
      ? tr('You paused this conversation. Open members to resume.')
      : tr('The conversation is paused.');
}
function chatPanel() {
  const current = room();
  const draft = readDraft();
  S.reply = draft.reply ? { id: draft.reply, state: 'checking' } : null;
  return `<div class="chat-layout${S.space.peer ? ' direct-chat' : ''}">
  <aside class="room-column" aria-label="${tr('Chat')}">
   ${rowTitle(tr('Chat'), S.space.peer ? tool('switch', tr('Switch space'), 'spaces') : tool('new-room', tr('Create channel'), 'plus'))}
   <nav class="picker" id="room-list" aria-label="${tr('Channels')}">${S.rooms.map(channelLink).join('')}</nav>
   <div class="picker" id="direct-list">${directList()}</div>
   <div class="side-footer">${button('members', tr('Members'), 'people', 'bare')}${isOwner() ? button('invite', tr('Invite'), 'invite', 'bare') : ''}</div>
  </aside>
  <div class="conversation">
    <div class="chat-head">
      <h1 class="chat-heading"><button class="room-title" data-action="rooms" aria-haspopup="dialog"></button></h1>
      <div class="inline">${tool('audio', tr('Call'), 'calls')}${tool('search-chat', tr('Search this channel'), 'search')}${S.space.peer ? tool('members', tr('Members and settings'), 'info') : tool('chat-info', tr('In this space'), 'info')}</div>
    </div>
    <div id="searchbar" hidden><form data-form="search-chat">${icon('search')}<input type="search" aria-label="${tr('Search messages')}" placeholder="${lang === 'ru' ? 'Поиск в' : 'Search in'} #${esc(current.name)}" name="query" maxlength="120"><button class="btn quiet">${tr('Search')}</button>${tool('clear-search', tr('Close search'), 'close')}</form></div>
    <div id="log" tabindex="0" role="log" aria-label="${tr('Channel messages')}">
      <div class="chat-timeline">
        <div class="scroll-content"></div>
        <div id="outbox" hidden></div>
      </div>
    </div>
    <div class="composer-wrap">
      <p class="hint" id="paused-chat" hidden></p><div id="reply-bar"></div><div id="edit-bar" hidden></div>
      <div id="send-feedback" role="alert" hidden><span></span><button type="button" data-action="retry-message">${tr('Retry')}</button></div>
      <form class="composer" data-form="message" data-room="${draftKey()}">
       <div class="composer-field">
         ${tool('upload', tr('Share a file'), 'plus')}
         <textarea name="text" aria-label="${tr('Message')}" maxlength="8000" rows="1" placeholder="${tr('Message')}">${esc(draft.text)}</textarea>
       </div>
       <button class="send-btn" disabled aria-label="${tr('Send message')}">${icon('send', 21)}</button>
       ${tool('record-voice', tr('Start recording'), 'mic', '', 'voice-shortcut')}
      </form>
    </div>
  </div>
 </div>`;
}
function contextPanel() {
  const upcoming = S.events.find((e) => e.end > Date.now());
  return `<button class="members" data-action="members">${stack(S.members)}${number(S.members.length, 'member')}${icon('right', 16)}</button>
  ${upcoming ? `<h3>${tr('Next event')}</h3>${eventRow(upcoming)}` : ''}
  ${button('new-event', tr('Plan an event'), 'events', 'bare')}
  <h3>${tr('Shared files')}</h3>${S.files.slice(0, 4).map(fileRow).join('') || `<p class="muted">${tr('No files yet.')}</p>`}
  ${button('all-files', tr('Open Drive'), 'arrow', 'bare')}`;
}
function formatText(text) {
  return String(text)
    .split(/(https?:\/\/[^\s<>"']+)/g)
    .map((part, i) =>
      i % 2 ? `<a href="${esc(part)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>` : esc(part)
    )
    .join('');
}
function messageRow(m, prior) {
  const grouped =
    prior &&
    !S.query &&
    prior.user === m.user &&
    prior.source === m.source &&
    day(prior.created) === day(m.created) &&
    m.created >= prior.created &&
    m.created - prior.created < 180000;
  const f = S.files.find((a) => a.id === m.file);
  const e = S.events.find((a) => a.id === m.event);
  const author = m.source === 'github' ? 'GitHub' : m.name;
  const own = m.user === S.user.id && !m.source;
  const kind = f && isPicture(f) ? ' photo-post' : e || f ? ' card-post' : '';
  const voice = f && isVoiceFile(f);
  const reactions = reactionButtons(m);
  const attach = f
    ? isPicture(f)
      ? `<button type="button" class="photo" data-action="file" data-id="${f.id}"><img alt="${esc(f.name)}" src="${fileURL(f.id, true)}" loading="lazy"></button>`
      : voice
        ? voiceRow(f, m.id)
        : attachmentVideoType(f)
          ? videoRow(f)
          : `<div class="attachment">${fileRow(f)}</div>`
    : '';
  return `<article class="message${grouped ? ' consecutive' : ''}${own ? ' outgoing' : ''}${kind}" data-msg="${m.id}">
  <div class="body">
   <div class="who">${!S.space.peer && !own && !grouped ? `<b>${esc(author)}</b>` : ''}${m.edited ? `<small>${tr('edited')}</small>` : ''}</div>
   ${m.reply ? `<button type="button" class="quote" data-action="original-message" data-id="${m.reply}">${icon('reply', 14)} ${esc(m.replyName)} · ${esc(maxText(m.replyText || tr('Attachment'), 100))}</button>` : ''}
   ${m.text ? `<div class="words">${formatText(m.text)}</div>` : ''}
   ${attach}
   ${e ? `<div class="attachment">${eventRow(e)}</div>` : ''}
   ${reactions ? `<div class="reactions">${reactions}</div>` : ''}
  </div>
  ${voice ? '' : `<div class="message-tools"><button type="button" class="tool" data-action="message-options" data-id="${m.id}" aria-haspopup="dialog" aria-label="${tr('Message actions')} · ${esc(author)} · ${esc(clock(m.created))}" title="${tr('Message actions')}"><time>${esc(clock(m.created))}</time>${icon('dots')}</button></div>`}
 </article>`;
}
const reducedChatMotion = matchMedia('(prefers-reduced-motion: reduce)');
const messageMotions = new Map();

function bounceMessagePart(part) {
  if (!part || !sheetMotion.moves()) return;
  part.animate(
    [
      { transform: 'scale(.9)', opacity: 0.4 },
      { transform: 'scale(1.025)', opacity: 1, offset: 0.64 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 303, easing: 'ease-out' }
  );
}

// Only change the height of a row while the conversation is pinned to the
// composer. A reader further up the history keeps the same visible anchor.
function moveMessage(row, kind, before = 0) {
  const log = row.closest('#log');
  const removing = kind === 'delete';
  messageMotions.get(row)?.();
  if (removing) {
    row.inert = true;
    row.setAttribute('aria-hidden', 'true');
    row.removeAttribute('data-msg');
  }
  const bounds = log.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  if (
    reducedChatMotion.matches ||
    document.hidden ||
    liveWindow?.open ||
    pendingNavigation ||
    rect.bottom <= bounds.top ||
    rect.top >= bounds.bottom ||
    (modal.open &&
      !modal.querySelector(
        '[data-form="edit-message"][data-busy], [data-action="remove-message"][aria-busy]'
      ))
  ) {
    if (removing) row.remove();
    return;
  }
  if (log.scrollTop > -8 && Math.max(before, rect.height) < bounds.height * 0.65) {
    row.style.setProperty('--from-height', (removing ? rect.height : before) + 'px');
    row.style.setProperty('--to-height', (removing ? 0 : rect.height) + 'px');
    row.setAttribute('data-resize', '');
  }
  row.dataset.motion = kind;
  const finish = () => {
    if (messageMotions.get(row) !== finish) return;
    messageMotions.delete(row);
    if (removing) {
      const anchor = log.isConnected && readingPosition(log);
      row.remove();
      if (anchor) restoreReading(log, anchor);
    } else {
      delete row.dataset.motion;
      row.removeAttribute('data-resize');
      row.style.removeProperty('--from-height');
      row.style.removeProperty('--to-height');
      row.style.removeProperty('--send-offset');
    }
  };
  messageMotions.set(row, finish);
  const animations = row
    .getAnimations({ subtree: true })
    .filter((a) => a.animationName?.startsWith('message-'));
  Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
}

function messageArrival(row) {
  moveMessage(row, row.classList.contains('outgoing') ? 'send' : 'receive', reconcileOutbox(row));
}

// Keep a reaction attached to its message. Only an emoji whose count or
// selected state changed moves, including updates from another device.
function syncReactions(body, next) {
  const current = $('.reactions', body);
  const incoming = $('.reactions', next);
  if (!incoming || current?.isEqualNode(incoming)) return;
  const changed = [];
  for (const item of incoming.children) {
    const prior =
      current && [...current.children].find((button) => button.dataset.emoji === item.dataset.emoji);
    if (
      !prior ||
      prior.textContent !== item.textContent ||
      prior.getAttribute('aria-pressed') !== item.getAttribute('aria-pressed')
    )
      changed.push(item.dataset.emoji);
  }
  return changed;
}

function pulseReactions(body, changed, selected) {
  if (!changed?.length || reducedChatMotion.matches || document.hidden || liveWindow?.open || modal.open)
    return;
  for (const emoji of $$('.reactions button', body)) {
    if (!changed.includes(emoji.dataset.emoji)) continue;
    if (selected !== undefined && !sheetMotion.moves()) continue;
    if (selected) flashRays(emoji, true);
    if (selected === false)
      $('svg', emoji).animate([{ scale: '0.86' }, { scale: '1' }], { duration: 162, easing: 'ease-out' });
    $('span', emoji)?.animate(
      [
        { opacity: 0.35, translate: selected === false ? '0 -5px' : '0 5px' },
        { opacity: 1, translate: '0 0' },
      ],
      { duration: 156, easing: 'ease-out' }
    );
  }
}

// Keep the text node (and any selection in it) if only a reaction, quote
// or attachment changed.
function syncMessageBody(body, next) {
  if (body.isEqualNode(next)) return;
  const parts = [...next.children];
  for (const part of [...body.children])
    if (!parts.some((item) => item.className === part.className)) part.remove();
  for (const [i, part] of parts.entries()) {
    const old = body.children[i];
    if (!old || old.className !== part.className) body.insertBefore(part, old || null);
    else if (old.dataset.voice && old.dataset.voice === part.dataset.voice) continue;
    else if (old.dataset.video && old.dataset.video === part.dataset.video) continue;
    else if (!old.isEqualNode(part)) {
      if (part.tagName === 'DIV') replaceContent(old, part.innerHTML);
      else old.replaceWith(part);
    }
  }
}

function appendMessages(items) {
  if (!items.length) return;
  const log = $('#log');
  if (!log) return;
  const list = $('.scroll-content', log),
    last = S.messages.at(-1);
  if (!last || !list || S.query) {
    S.messages.push(...items);
    showMessages(false, 'new');
    return;
  }
  // The log grows upward from zero. Keep older messages stationary on arrival.
  const offset = log.scrollTop;
  const previousHeight = log.scrollHeight;
  let prev = day(last.created);
  for (const item of items) {
    const date = day(item.created);
    if (date !== prev) list.insertAdjacentHTML('beforeend', `<div class="day">${date}</div>`);
    list.insertAdjacentHTML('beforeend', messageRow(item, S.messages.at(-1)));
    prev = date;
    S.messages.push(item);
  }
  if (offset > -8) messageArrival(list.lastElementChild);
  else log.scrollTop = offset - (log.scrollHeight - previousHeight);
  reconcileOutbox();
}
// A server change can arrive before the write response. Reconcile by ID so
// the second refresh leaves selection, focus and in-flight motion untouched.
function syncMessages(list, markup, mode) {
  const fragment = document.createElement('template');
  fragment.innerHTML = markup;
  const key = (node) =>
    node.dataset.msg ||
    (node.matches('.day') ? 'day-' + node.nextElementSibling?.dataset.msg : node.dataset.action || 'empty');
  const rows = new Map([...list.children].filter((node) => !node.inert).map((node) => [key(node), node]));
  const fresh = new Map([...fragment.content.children].map((node) => [key(node), node]));
  const live = (mode === 'refresh' || mode === 'new') && !S.query;
  const latest = Number([...rows.values()].at(-1)?.dataset.msg || 0);
  const removed = [...rows].filter(([id, row]) => row.dataset.msg && !fresh.has(id));
  for (const [id, row] of rows) {
    if (fresh.has(id)) continue;
    if (row.contains(document.activeElement) || row.contains(popoverOwner)) {
      const neighbor =
        row.nextElementSibling?.closest('.message') || row.previousElementSibling?.closest('.message');
      const target = neighbor?.querySelector('[data-action=message-options]') || list.closest('#log');
      if (row.contains(popoverOwner)) popoverOwner = target;
      if (row.contains(document.activeElement)) target.focus({ preventScroll: true });
    }
    if (live && row.dataset.msg && removed.length === 1 && (!S.more || Number(id) >= S.messages[0]?.id)) {
      moveMessage(row, 'delete');
      announce(tr('Message was removed.'));
    } else row.remove();
  }
  let cursor = list.firstElementChild;
  for (const [id, incoming] of fresh) {
    while (cursor?.inert) cursor = cursor.nextElementSibling;
    const row = rows.get(id);
    if (!row) {
      list.insertBefore(incoming, cursor);
      if (
        live &&
        Number(id) > latest &&
        Number(id) === S.messages.at(-1)?.id &&
        list.closest('#log').scrollTop > -8
      )
        messageArrival(incoming);
      continue;
    }
    cursor = row.nextElementSibling;
    if (!row.dataset.msg) continue;
    const body = $('.body', row);
    const next = $('.body', incoming);
    const edit = live && $('.words', body)?.textContent !== $('.words', next)?.textContent;
    const height = edit ? row.getBoundingClientRect().height : 0;
    row.classList.toggle('consecutive', incoming.classList.contains('consecutive'));
    for (const kind of ['photo-post', 'card-post'])
      row.classList.toggle(kind, incoming.classList.contains(kind));
    // History and file metadata can arrive in either order. The audio
    // player owns the time button. Hand its place and any existing focus
    // back and forth without recreating the player on ordinary refreshes.
    const tools = $('.message-tools', row);
    const replacement = $('.message-tools', incoming);
    const moveTools = !!tools !== !!replacement;
    const previous = moveTools && (tools || $('.voice-note', row));
    const focus = previous && previous.contains(document.activeElement);
    const owner = previous && popoverOwner && previous.contains(popoverOwner);
    const reactions = live && !edit && syncReactions(body, next);
    syncMessageBody(body, next);
    if (moveTools) {
      if (tools) tools.remove();
      else row.append(replacement);
      if (owner || focus) {
        const target = $('[data-action=message-options]', row) || list.closest('#log');
        if (owner) popoverOwner = target;
        if (focus) target.focus({ preventScroll: true });
      }
    }
    if (reactions) pulseReactions(body, reactions);
    if (edit) moveMessage(row, 'edit', height);
  }
}
function showMessages(toBottom = false, mode = '') {
  const el = $('#log');
  if (!el) return;
  const offset = el.scrollTop;
  let prev = '';
  const html = S.messages
    .map((m, index) => {
      const date = day(m.created),
        line = date === prev ? '' : `<div class="day">${date}</div>`;
      prev = date;
      return line + messageRow(m, S.messages[index - 1]);
    })
    .join('');
  const markup =
    (S.more ? button('older', tr('Earlier messages'), '', 'quiet') : '') +
    (html ||
      blank(
        S.query ? 'search' : 'chat',
        S.query ? tr('No results') : tr('Start the conversation'),
        S.query ? tr('Try another phrase.') : tr('Everyone in this space can read this channel.')
      ));
  const list = $('.scroll-content', el);
  if (list.childElementCount && mode !== 'latest') syncMessages(list, markup, mode);
  else replaceContent(list, markup);
  el.scrollTop = toBottom ? 0 : offset;
  reconcileOutbox();
}
function resizeComposer() {
  const text = $('.composer textarea');
  if (!text) return;
  const log = $('#log');
  const offset = log?.scrollTop;
  const height = offset < -8 ? log.clientHeight : 0;
  updateSendButton();
  if (text.value !== text.form.failedValue) $('#send-feedback').hidden = true;
  const caretAtEnd = text.selectionEnd === text.value.length;
  const scroll = text.scrollTop;
  text.style.height = 'auto';
  text.style.height = text.scrollHeight + 'px';
  text.scrollTop = caretAtEnd ? text.scrollHeight : scroll;
  if (height) log.scrollTop = offset + log.clientHeight - height;
}
// A POST acknowledgement and its watch event often arrive together.
// Share one catch-up read, then drain any later notifications in order.
let incoming;
async function receiveMessages(id) {
  const view = turn;
  if (S.messages.at(-1)?.id >= id) return;
  if (incoming?.view === view) {
    incoming.until = Math.max(incoming.until, id);
    return incoming.done;
  }
  const batch = { view, until: id };
  incoming = batch;
  batch.done = (async () => {
    for (;;) {
      const until = batch.until;
      await loadMessages('new');
      if (view !== turn || S.query || batch.until === until || S.messages.at(-1)?.id >= batch.until) return;
    }
  })();
  try {
    await batch.done;
  } finally {
    if (incoming === batch) incoming = null;
  }
}
let historyTurn = 0,
  revalidating;
async function historyWindow(path, query, mode, request) {
  const data = await api(path + '/messages?' + query);
  if (request !== historyTurn || (mode !== 'refresh' && mode !== 'return')) return data;
  const first = S.messages[0]?.id;
  const pageSize = data.messages.length;
  // Revalidate the pages the reader opened. Use a single extra page for
  // new arrivals, so a long offline period cannot fetch the entire room.
  if (!data.more || !pageSize || !first || (S.messages.length <= pageSize && !S.more)) return data;
  const limit = Math.ceil(S.messages.length / pageSize);
  for (let page = 0; page < limit && data.more && data.messages[0].id > first; page++) {
    query.set('before', data.messages[0].id);
    const older = await api(path + '/messages?' + query);
    if (request !== historyTurn) return data;
    data.more = older.more;
    data.messages = older.messages.concat(data.messages);
  }
  return data;
}

async function loadMessages(mode = 'latest') {
  const path = chatPath();
  // An arrival racing an edit or deletion needs the updated history too.
  if (mode === 'new' && revalidating === historyTurn) mode = 'refresh';
  const turn = ++historyTurn;
  if (!room() || S.app !== 'chat') return;
  if (mode === 'refresh' || mode === 'return') revalidating = turn;
  const query = new URLSearchParams();
  if (S.query) query.set('q', S.query);
  if (mode === 'older' && S.messages.length) query.set('before', S.messages[0].id);
  if (mode === 'new' && S.messages.length && !S.query) query.set('after', S.messages.at(-1).id);
  let data;
  try {
    data = await historyWindow(path, query, mode, turn);
  } catch (error) {
    if (turn !== historyTurn || path !== chatPath() || S.app !== 'chat') return;
    if (S.reply?.state === 'checking') {
      S.reply.state = 'failed';
      showReply();
    }
    throw error;
  } finally {
    if (revalidating === turn) revalidating = null;
  }
  if (turn !== historyTurn || path !== chatPath() || S.app !== 'chat') return;
  const previous = $('#log');
  const reading =
    (mode === 'return' || mode === 'refresh' || mode === 'older') && previous
      ? S.messages.length
        ? readingPosition(previous)
        : workspaceContext().reading?.get(S.rid)
      : null;
  if (mode === 'older') S.messages = [...data.messages, ...S.messages];
  else if (query.has('after')) {
    const seen = new Set(S.messages.map((m) => m.id));
    appendMessages(data.messages.filter((m) => !seen.has(m.id)));
  } else S.messages = data.messages;
  if (!query.has('after')) S.more = data.more;
  const log = $('#log');
  if (!log) return;
  if (!query.has('after')) {
    showMessages(mode === 'latest' || mode === 'return', mode);
    reconcileReply();
    restoreReading(log, reading);
  } else if (S.reply?.state === 'checking') checkReply();
  if (mode !== 'older') markRead();
  if (query.has('after') && data.more) await loadMessages('new');
}
function markRead() {
  const current = room();
  const log = $('#log');
  if (
    S.app !== 'chat' ||
    !current ||
    !S.messages.length ||
    S.query ||
    document.hidden ||
    modal.open ||
    liveWindow?.open ||
    pendingNavigation ||
    !log ||
    !log.clientHeight ||
    log.scrollTop <= -8
  )
    return;
  const latest = S.messages.at(-1).id;
  if (latest <= current.lastRead) return;
  const before = current.lastRead,
    unread = current.unread;
  current.lastRead = latest;
  current.unread = 0;
  post(chatPath() + '/read', { last: latest }).catch(() => {
    if (current.lastRead !== latest) return;
    current.lastRead = before;
    current.unread = unread;
    if (current === room()) showUnread();
  });
  showUnread();
}
function showUnread() {
  S.space.unread = S.rooms.reduce((n, r) => n + r.unread, 0);
  const sidebar = $('#room-list');
  if (sidebar) sidebar.innerHTML = S.rooms.map(channelLink).join('');
  const tab = $('[data-nav="chat"]');
  if (tab) {
    $('.unread', tab)?.remove();
    tab.insertAdjacentHTML('beforeend', statusBadge(S.space.unread));
  }
}
// A search result can open a short context page outside the loaded timeline.
// Retain those rows only for their sheet and the selected row's action menu.
const contextMessages = new WeakMap();
function messageForAction(id) {
  return (
    S.messages.find((m) => m.id === id) ||
    (modal.open && contextMessages.get($('.modal-body', modal))?.find((m) => m.id === id))
  );
}
const mayEditMessage = (message) =>
  !S.space.paused && message.user === S.user.id && !message.source && !!message.text;
function options(id, trigger, point) {
  if (pendingNavigation?.panel || liveWindow?.open || S.app !== 'chat') return;
  const m = messageForAction(id);
  if (!m) return;
  const keyboard = trigger?.matches(':focus-visible');
  const active = !S.space.paused;
  const items = [
    active && button('reply', tr('Reply'), 'reply', 'bare', id),
    m.file && voiceMenu(m),
    m.text && button('copy-message', tr('Copy'), 'copy', 'bare', id),
    mayEditMessage(m) && button('edit-message', tr('Edit'), 'edit', 'bare', id),
    m.text && active && button('event-from', tr('Turn into event'), 'events', 'bare', id),
    allows(m) && button('delete-message', tr('Delete'), 'trash', 'bare red', id),
  ].filter(Boolean);
  if (!items.length) return notify(tr('This conversation is paused.'));
  const reactions = active ? `<div class="emoji-line">${reactionButtons(m, true)}</div>` : '';
  show(tr('Message actions'), reactions + '<div class="picker">' + items.join('') + '</div>', 'message-menu');
  if (!S.messages.includes(m)) contextMessages.set($('.modal-body', modal), [m]);
  if (!trigger?.isConnected) return;
  popoverOwner = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  const bounds = trigger.getBoundingClientRect();
  const body = trigger.closest('.message')?.querySelector('.body')?.getBoundingClientRect() || bounds;
  const x = point?.x ?? bounds.right,
    y = point?.y ?? bounds.bottom;
  const w = modal.offsetWidth,
    h = modal.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const viewport = window.visualViewport;
  const margin = (viewport?.offsetTop || 0) + 9;
  const bottom = margin + (viewport?.height || document.documentElement.clientHeight) - 18;
  const left = point ? (x + w + 12 <= vw ? x + 3 : x - w - 3) : x - w;
  // Measure the whole message, not just its timestamp. For very long
  // messages reserve a line of context in the menu itself.
  const below = bottom - body.bottom - 7;
  const above = body.top - margin - 7;
  const fits = h <= Math.max(above, below);
  if (!fits && m.text) {
    const snippet = document.createElement('p');
    snippet.className = 'trim menu-context';
    snippet.textContent = m.text;
    $('.modal-body', modal).prepend(snippet);
  }
  const top = below >= h ? body.bottom + 7 : above >= h ? body.top - h - 7 : y - h / 2;
  modal.style.setProperty('--action-x', Math.max(9, Math.min(vw - w - 9, left)) + 'px');
  modal.style.setProperty('--action-y', Math.max(margin, Math.min(bottom - modal.offsetHeight, top)) + 'px');
  modal.style.transformOrigin = (x > vw / 2 ? 'right ' : 'left ') + (top < y ? 'bottom' : 'top');
  if (!matchMedia('(pointer:coarse)').matches || keyboard)
    $('.picker :is(button,a)', modal).focus({ preventScroll: true });
}
// A timestamp, a tap on the text, a long press or a keyboard shortcut all
// open the same actions. Text selections, links and attachment taps win.
document.addEventListener('click', (event) => {
  if (
    event.defaultPrevented ||
    modal.open ||
    liveWindow?.open ||
    event.button ||
    event.detail > 1 ||
    !getSelection()?.isCollapsed
  )
    return;
  const content = event.target.closest('#log .body');
  if (
    !content ||
    event.target.closest('button,a,input,textarea,.voice-note,.video-note') ||
    event.target.closest('[inert]')
  )
    return;
  const row = content.closest('[data-msg]');
  if (!row || row.querySelector('.swipe-reply')) return;
  if (event.pointerType === 'mouse' && matchMedia('(pointer:fine)').matches) return;
  options(Number(row.dataset.msg), $('[data-action=message-options]', row));
});
function messageMenuKey(event) {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
  const row = event.target.closest('.message[data-msg]');
  if (!row || event.target.closest('a, input, textarea') || !getSelection()?.isCollapsed) return;
  event.preventDefault();
  options(Number(row.dataset.msg), $('[data-action=message-options]', row));
}
// WebKit can select a word while opening the context menu. Preserve deliberate selections.
let menuSelection = false;
document.addEventListener(
  'pointerdown',
  (e) => {
    menuSelection = (e.button === 2 || e.ctrlKey) && !!getSelection()?.toString();
  },
  true
);
document.addEventListener('contextmenu', (e) => {
  if (modal.open || e.pointerType === 'touch' || pendingNavigation || liveWindow?.open) return;
  const msg = e.target.closest('#log .message[data-msg]');
  const photo = e.target.closest('#log .photo');
  if (msg && photo && !menuSelection) {
    e.preventDefault();
    options(Number(msg.dataset.msg), photo, { x: e.clientX, y: e.clientY });
    return;
  }
  if (!msg || e.target.closest('a,button:not(.voice-play),input,textarea') || menuSelection) return;
  e.preventDefault();
  if (getSelection()?.anchorNode && msg.contains(getSelection().anchorNode)) getSelection().removeAllRanges();
  const trigger = $('[data-action=message-options]', msg);
  options(Number(msg.dataset.msg), trigger, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null);
});
modal.addEventListener('keydown', (e) => {
  if (!modal.classList.contains('message-menu') || !modal.open || e.altKey || e.ctrlKey || e.metaKey) return;
  const reactions = $$('.emoji-line button', modal),
    actions = $$('.picker :is(button,a)', modal);
  const el = document.activeElement,
    r = reactions.indexOf(el),
    i = actions.indexOf(el);
  let next;
  if (e.key === 'Home') next = actions[0];
  if (e.key === 'End') next = actions.at(-1);
  if (e.key === 'ArrowDown') next = r >= 0 ? actions[0] : actions[i + 1] || reactions[0];
  if (e.key === 'ArrowUp') next = r >= 0 ? actions.at(-1) : actions[i - 1] || reactions[0];
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    next =
      reactions[r < 0 ? 0 : (r + (e.key === 'ArrowRight' ? 1 : -1) + reactions.length) % reactions.length];
  if (next) {
    e.preventDefault();
    next.focus();
  }
});
window.addEventListener('resize', () => {
  if (popoverOwner && modal.matches('.message-menu[open]') && !matchMedia('(pointer:coarse)').matches)
    closeModal();
});

async function sendMessage(form) {
  if (
    !S.user ||
    S.app !== 'chat' ||
    !S.space ||
    S.space.paused ||
    S.reply?.state ||
    pendingNavigation?.panel ||
    !form.isConnected ||
    form.dataset.room !== draftKey() ||
    editingMessage(form)
  )
    return;
  const key = draftKey();
  const added = beginDelivery(form);
  if (!added) return;
  // A second tap at the same spot belongs to Send, never to the microphone.
  form.voiceAfter = performance.now() + 420;
  const state = outgoing.get(key);
  if (!state.retry && (document.activeElement === document.body || form.contains(document.activeElement)))
    form.elements.text.focus({ preventScroll: true });
  if (state.pending.find((item) => !item.id) !== added) return;

  // Serialize writes per destination. Switching rooms must neither redirect a
  // queued post nor make the new room wait for the old room's connection.
  const path = chatPath() + '/messages';
  const { sid, rid } = S;
  const author = S.user.id;
  const active = () => outgoing.get(key) === state && S.user?.id === author;
  const here = () => active() && S.app === 'chat' && draftKey() === key;
  const finish = (attempt, failure) => {
    if (!active()) return;
    state.pending.splice(state.pending.indexOf(attempt), 1);
    if (failure) failDelivery(state, attempt, failure, here());
    if (here()) resizeComposer();
    if (!state.pending.length && !state.failed.length) outgoing.delete(key);
  };
  let denied = false;
  while (active()) {
    const attempt = state.pending.find((item) => !item.id);
    if (!attempt) return;
    const { text, reply, client } = attempt;
    let message = attempt.seen;
    try {
      const space = S.spaces.find((item) => item.id === sid);
      if (denied || !space || space.paused || (S.sid === sid && !S.rooms.some((r) => r.id === rid)))
        throw { code: 403 };
      // A watch echo can release the next write while the HTTP response stalls.
      attempt.after = here() ? S.messages.at(-1)?.id || 0 : 0;
      if (!message) {
        const echo = new Promise((resolve) => {
          attempt.confirm = resolve;
        });
        message = await Promise.race([echo, post(path, { text, reply, client })]);
      }
      if (
        !Number.isSafeInteger(message?.id) ||
        message.id <= 0 ||
        message.room !== rid ||
        message.user !== author ||
        (message.client && message.client !== client)
      )
        throw Error();
    } catch (error) {
      denied = [401, 403, 404].includes(error.code);
      finish(attempt, error);
      continue;
    } finally {
      delete attempt.confirm;
    }
    if (!active()) return;
    // History can take another read when IDs skip across rooms. Keep the
    // preview until that read settles, without holding the next write.
    attempt.id = message.id;
    confirmDelivery(key, attempt, message, here)
      .catch((error) => {
        if (here()) report(error);
      })
      .finally(() => finish(attempt));
  }
}

async function confirmDelivery(key, attempt, m, here) {
  const { reply, current, query, reading } = attempt;
  const draft = readDraft(key);
  const unchanged = attempt.ownsDraft && draft.text === attempt.value && draft.reply === reply;
  attempt.ownsDraft = false;
  if (unchanged) writeDraft(key, '', 0);
  if (!here()) return;
  if (unchanged && reply && S.reply?.id === reply) {
    S.reply = null;
    showReply();
  }
  const log = $('#log');
  if (S.query) {
    if (!current() || !unchanged || S.query !== query) return;
    S.query = '';
    $('#searchbar').hidden = true;
    await loadMessages();
    const sent = $('[data-msg="' + m.id + '"]', log);
    if (current() && sent && !sent.dataset.motion && !S.query) {
      // Replacing a search result already reconciled the local row.
      if (attempt.seen) sent.setAttribute('data-delivered', '');
      messageArrival(sent);
    }
  } else if (S.messages.at(-1)?.id + 1 === m.id && revalidating !== historyTurn) {
    appendMessages([m]);
  } else if (!S.messages.some((item) => item.id === m.id)) await receiveMessages(m.id);
  if (current() && unchanged && !S.query && !pendingNavigation && !modal.open) {
    const position = readingPosition(log);
    if (
      position &&
      (!reading || position.id !== reading.id || Math.abs(position.offset - reading.offset) > 2)
    )
      return;
    log.scrollTop = 0;
    markRead();
  }
}
const chatActions = {
  'chat-info': () => show(S.space.name, '<div class="chat-context">' + contextPanel() + '</div>'),
  'new-room': () =>
    show(
      tr('Create a channel'),
      form(
        'new-room',
        field(tr('Channel name'), 'name', { max: 48, hint: 'weekend-plans' }) +
          `<p class="hint">${tr('Everyone in this space can read this channel.')}</p>`,
        tr('Create channel')
      )
    ),
  rooms: () => switcher(true),
  room: (id) => go('chat', S.sid, id),
  older: () => loadMessages('older'),
  'search-chat': () => {
    if (modal.open) closeModal();
    $('#searchbar').hidden = false;
    $('#searchbar input').focus();
  },
  'clear-search': () => {
    S.query = '';
    $('#searchbar').hidden = true;
    $('#searchbar input').value = '';
    return loadMessages();
  },
  'message-options': (id, el) =>
    el.classList.contains('voice-time') ? recordingOptions(el) : options(id, el),
  'retry-message': () => $('.composer')?.requestSubmit(),
  'record-voice': (_, trigger) => {
    const form = trigger.form;
    if (
      !form?.isConnected ||
      form.dataset.room !== draftKey() ||
      form.elements.text.value ||
      !form.hasAttribute('data-mic') ||
      form.dataset.busy ||
      editingMessage(form) ||
      S.reply?.state ||
      modal.open ||
      performance.now() < form.voiceAfter
    )
      return;
    openVoiceRecorder(uploadDestination());
  },
  'retry-reply': checkReply,
  'original-message': (id) => {
    const node = $('#log [data-msg="' + id + '"]');
    if (!node) return openFoundMessage({ room: S.rid, id }, S.sid);
    closeModal();
    node.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
    markFoundMessage(node);
  },
  reply: (id) => {
    if (editingMessage($('.composer'))) return notify(tr('Finish editing the current message first.'));
    if (S.space.paused) return notify(tr('This conversation is paused.'));
    const original = messageForAction(id);
    closeModal();
    setReply(original || { id, state: 'checking' });
    if (!S.messages.includes(original)) checkReply();
    $('.composer textarea').focus({ preventScroll: true });
  },
  'cancel-reply': () => {
    setReply(null);
    $('.composer textarea')?.focus({ preventScroll: true });
  },
  'copy-message': (id) => {
    const text = messageForAction(id)?.text;
    closeModal();
    return copy(text || '', $('#log [data-msg="' + id + '"] [data-action=message-options]'));
  },
  react: toggleReaction,
  'edit-message': startMessageEdit,
  'cancel-edit': () => finishMessageEdit($('.composer')),
  'delete-message': (id) => {
    if (!allows(messageForAction(id))) return;
    const origin = popoverOwner;
    confirmAction(
      tr('Delete message?'),
      tr('It will disappear for everyone in this channel. Shared files and events stay in their own apps.'),
      tr('Delete'),
      'remove-message',
      id
    );
    if (origin?.isConnected) popoverOwner = origin;
    $('[data-action=close]', $('.modal-body', modal)).focus({ preventScroll: true });
  },
  'remove-message': async (id) => {
    const current = trackView();
    await api(base() + '/messages/' + id, 'DELETE');
    if (!current()) return;
    closeModal();
    await loadMessages('refresh');
  },
  'event-from': (id) => eventForm(null, messageForAction(id)?.text || ''),
};
