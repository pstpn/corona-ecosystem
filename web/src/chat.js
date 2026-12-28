'use strict';
const room = () => S.rooms.find((r) => r.id === S.rid);
const chatPath = () => base() + '/rooms/' + S.rid;
const draftKey = () => ['draft', S.user.id, S.sid, S.rid].join('.');
const emojis = ['👍', '❤️', '🔥', '🙌', '😂', '✅'];

// Keep the last message visible when the keyboard, reply or draft takes up more
// room. Only follow the bottom if the reader was there before the resize.
function watchConversation(log) {
  const workspace = log.closest('.workspace');
  const viewport = window.visualViewport;
  const events = new AbortController();
  const options = { signal: events.signal };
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
  if (S.space.paused)
    paused.textContent = S.space.pausedByMe
      ? tr('You paused this conversation. Open members to resume.')
      : tr('The conversation is paused.');
}
function chatPanel() {
  const current = room();
  return `<div class="chat-layout">
  <aside class="room-column">
   ${rowTitle(tr('Chat'), S.space.peer ? tool('switch', tr('Switch space'), 'spaces') : tool('new-room', tr('Create channel'), 'plus'))}
   <nav class="picker" id="room-list" aria-label="${tr('Channels')}">${S.rooms.map(channelLink).join('')}</nav>
   <div class="picker" id="direct-list">${directList()}</div>
   <div class="side-footer">${button('members', tr('Members'), 'people', 'bare')}${isOwner() ? button('invite', tr('Invite'), 'invite', 'bare') : ''}</div>
  </aside>
  <div class="conversation">
    <header class="chat-head">
      <button class="room-title" data-action="rooms">${icon(S.space.peer ? 'lock' : 'hash')}<h1 class="trim">${esc(S.space.peer ? S.space.name : current.name)}</h1>${icon('down', 15)}</button>
      <div class="inline">${tool('audio', tr('Call'), 'calls')}${tool('search-chat', tr('Search this channel'), 'search')}${tool('new-event', tr('Plan an event'), 'events')}${tool('members', tr('Show members'), 'people')}</div>
    </header>
    <div id="searchbar" hidden><form data-form="search-chat">${icon('search')}<input type="search" aria-label="${tr('Search messages')}" placeholder="${lang === 'ru' ? 'Поиск в' : 'Search in'} #${esc(current.name)}" name="query" maxlength="120"><button class="btn quiet">${tr('Search')}</button>${tool('clear-search', tr('Close search'), 'close')}</form></div>
    <div id="log" tabindex="0" role="log" aria-label="${tr('Channel messages')}"></div>
    <div class="composer-wrap">
      <p class="hint" id="paused-chat" hidden></p><div id="reply-bar"></div>
      <div id="send-feedback" role="alert" hidden><span></span><button type="button" data-action="retry-message">${tr('Retry')}</button></div>
      <form class="composer" data-form="message">
       ${tool('upload', tr('Share a file'), 'attach')}
       <textarea name="text" aria-label="${tr('Message')}" maxlength="8000" rows="1" placeholder="${tr('Message')} #${esc(current.name)}">${esc(saved.get(draftKey()))}</textarea>
       <button class="send-btn" aria-label="${tr('Send message')}">${icon('send', 21)}</button>
      </form>
    </div>
  </div>
  <aside class="chat-context">${contextPanel()}</aside>
 </div>`;
}
function contextPanel() {
  const upcoming = S.events.find((e) => e.end > Date.now());
  return `${rowTitle(tr('In this space'), tool('members', tr('Members and settings'), 'dots'))}
  <button class="members" data-action="members">${stack(S.members)}${number(S.members.length, 'member')}</button>
  ${upcoming ? `<h3>${tr('Next event')}</h3>${eventRow(upcoming)}` : ''}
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
    !m.reply &&
    !m.edited &&
    prior.user === m.user &&
    prior.source === m.source &&
    day(prior.created) === day(m.created) &&
    m.created >= prior.created &&
    m.created - prior.created < 180000;
  const f = S.files.find((a) => a.id === m.file);
  const e = S.events.find((a) => a.id === m.event);
  const member = m.source === 'github' ? { id: 0, name: 'GitHub' } : { id: m.user, name: m.name };
  const reactions = emojis
    .map((emoji) => {
      const users = m.reactions.filter((r) => r.emoji === emoji).map((r) => r.user);
      return users.length
        ? `<button data-id="${m.id}" data-emoji="${emoji}" data-action="react" aria-pressed="${users.includes(S.user.id)}" title="${esc(users.map((id) => person(id).name).join(', '))}">${emoji} <span>${users.length}</span></button>`
        : '';
    })
    .join('');
  const attach = f
    ? isPicture(f)
      ? `<button type="button" class="photo" data-action="file" data-id="${f.id}"><img alt="${esc(f.name)}" src="${fileURL(f.id, true)}" loading="lazy"></button>`
      : `<div class="attachment">${fileRow(f)}</div>`
    : '';
  return `<article class="message ${grouped ? 'consecutive ' : ''}${m.user === S.user.id && !m.source ? 'outgoing' : ''}" data-msg="${m.id}">
  ${avatar(member, 37)}
  <div class="body">
   <div class="who"><b>${esc(member.name)}</b><time title="${esc(new Date(m.created).toLocaleString(lang))}">${esc(clock(m.created))}</time>${m.edited ? `<small>${tr('edited')}</small>` : ''}</div>
   ${m.reply ? `<button type="button" class="quote" data-action="original-message" data-id="${m.reply}">${icon('reply', 14)} ${esc(m.replyName)} · ${esc(maxText(m.replyText || tr('Attachment'), 100))}</button>` : ''}
   ${m.text ? `<div class="words">${formatText(m.text)}</div>` : ''}
   ${attach}
   ${e ? `<div class="attachment">${eventRow(e)}<div class="reaction-line">${voteButtons(e, true)}</div></div>` : ''}
   ${reactions ? `<div class="reactions">${reactions}</div>` : ''}
  </div>
  <div class="message-tools">${tool('reply', tr('Reply'), 'reply', m.id, 'fast-reply')}${tool('message-options', tr('Message actions'), 'dots', m.id)}</div>
 </article>`;
}
function appendMessages(items) {
  const log = $('#log');
  if (!log) return;
  const list = $('.scroll-content', log),
    last = S.messages.at(-1);
  if (!last || !list || S.query) {
    S.messages.push(...items);
    showMessages();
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
    list.lastElementChild?.classList.add('arrived');
    prev = date;
    S.messages.push(item);
  }
  log.scrollTop = offset > -54 ? 0 : offset - (log.scrollHeight - previousHeight);
}
function showMessages(toBottom = false) {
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
  el.innerHTML = `<div class="scroll-content">${S.more ? button('older', tr('Earlier messages'), '', 'quiet') : ''}${html || blank(S.query ? 'search' : 'chat', S.query ? tr('No results') : tr('Start the conversation'), S.query ? tr('Try another phrase.') : tr('Everyone in this space can read this channel.'))}</div>`;
  el.scrollTop = toBottom ? 0 : offset;
}
function resizeComposer() {
  const text = $('.composer textarea');
  if (!text) return;
  const submit = $('.send-btn', text.form);
  submit.disabled = !!text.form.dataset.busy || !text.value.trim();
  if (text.value !== text.form.failedValue) $('#send-feedback').hidden = true;
  text.style.height = 'auto';
  text.style.height = Math.min(text.scrollHeight, 140) + 'px';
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
let historyTurn = 0;
async function loadMessages(mode = 'latest') {
  const path = chatPath();
  const turn = ++historyTurn;
  if (!room() || S.app !== 'chat') return;
  const query = new URLSearchParams();
  if (S.query) query.set('q', S.query);
  if (mode === 'older' && S.messages.length) query.set('before', S.messages[0].id);
  if (mode === 'new' && S.messages.length && !S.query) query.set('after', S.messages.at(-1).id);
  const data = await api(path + '/messages?' + query);
  if (turn !== historyTurn || path !== chatPath() || S.app !== 'chat') return;
  if (mode === 'older') S.messages = [...data.messages, ...S.messages];
  else if (query.has('after')) {
    const seen = new Set(S.messages.map((m) => m.id));
    appendMessages(data.messages.filter((m) => !seen.has(m.id)));
  } else S.messages = data.messages;
  if (!query.has('after')) S.more = data.more;
  const log = $('#log');
  if (!log) return;
  if (!query.has('after')) showMessages(mode === 'latest' || mode === 'sent');
  if (
    !S.query &&
    mode !== 'older' &&
    S.messages.length &&
    document.visibilityState === 'visible' &&
    log.scrollTop > -8
  )
    markRead();
  if (query.has('after') && data.more) await loadMessages('new');
}
function markRead() {
  const current = room();
  if (!current || !S.messages.length || S.query || document.hidden) return;
  const latest = S.messages.at(-1).id;
  if (latest <= current.lastRead) return;
  current.lastRead = latest;
  current.unread = 0;
  post(chatPath() + '/read', { last: latest }).catch(() => {
    current.lastRead = 0;
  });
  S.space.unread = S.rooms.reduce((n, r) => n + r.unread, 0);
  const sidebar = $('#room-list');
  if (sidebar) sidebar.innerHTML = S.rooms.map(channelLink).join('');
  const tab = $('[data-nav="chat"]');
  if (tab) {
    $('.unread', tab)?.remove();
    tab.insertAdjacentHTML('beforeend', statusBadge(S.space.unread));
  }
}
function showReply() {
  const m = S.reply;
  const bar = $('#reply-bar');
  if (!bar) return;
  bar.innerHTML = m
    ? `${icon('reply', 17)}<span class="trim">${tr('Replying to')} ${esc(m.name)} · ${esc(maxText(m.text || tr('Attachment'), 85))}</span>${tool('cancel-reply', tr('Cancel reply'), 'close')}`
    : '';
}
function options(id, trigger, point) {
  const m = S.messages.find((m) => m.id === id);
  if (!m) return;
  show(
    tr('Message actions'),
    `<div class="emoji-line">${emojis.map((emoji) => `<button data-id="${id}" data-action="react" data-emoji="${emoji}" aria-pressed="${m.reactions.some((r) => r.user === S.user.id && r.emoji === emoji)}">${emoji}</button>`).join('')}</div>
 <div class="picker">${button('reply', tr('Reply'), 'reply', 'bare', id)}
 ${m.text ? button('copy-message', tr('Copy text'), 'copy', 'bare', id) + button('event-from', tr('Turn into event'), 'events', 'bare', id) : ''}
 ${m.user === S.user.id && !m.source && m.text ? button('edit-message', tr('Edit message'), 'edit', 'bare', id) : ''}
 ${allows(m) ? button('delete-message', tr('Delete message'), 'trash', 'bare red', id) : ''}</div>`,
    'message-menu'
  );
  if (!trigger?.isConnected) return;
  popoverOwner = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  const bounds = trigger.getBoundingClientRect();
  const x = point?.x ?? bounds.right,
    y = point?.y ?? bounds.bottom;
  const w = modal.offsetWidth,
    h = modal.offsetHeight;
  const left = point ? (x + w + 12 <= innerWidth ? x + 3 : x - w - 3) : x - w;
  const top = y + 7 + h <= innerHeight - 8 ? y + 7 : (point ? y : bounds.top) - h - 7;
  modal.style.setProperty('--action-x', Math.max(9, Math.min(innerWidth - w - 9, left)) + 'px');
  modal.style.setProperty('--action-y', Math.max(9, Math.min(innerHeight - h - 9, top)) + 'px');
  if (!matchMedia('(pointer:coarse)').matches) $('[data-action=reply]', modal).focus({ preventScroll: true });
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
  if (modal.open || matchMedia('(pointer:coarse)').matches) return;
  const msg = e.target.closest('#log .message');
  if (!msg || e.target.closest('a,button,input,textarea') || menuSelection) return;
  e.preventDefault();
  if (getSelection()?.anchorNode && msg.contains(getSelection().anchorNode)) getSelection().removeAllRanges();
  const trigger = $('[data-action=message-options]', msg);
  options(Number(msg.dataset.msg), trigger, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null);
});
modal.addEventListener('keydown', (e) => {
  if (!modal.classList.contains('message-menu') || !modal.open || e.altKey || e.ctrlKey || e.metaKey) return;
  const reactions = $$('.emoji-line button', modal),
    actions = $$('.picker button', modal);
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
  if (popoverOwner && modal.open && !matchMedia('(pointer:coarse)').matches) closeModal();
});

let pendingSend;
async function sendMessage(form) {
  const input = form.elements.text,
    text = input.value.trim();
  if (!text) return;
  const path = chatPath(),
    key = draftKey(),
    value = input.value;
  const reply = S.reply?.id || 0;
  if (pendingSend?.text !== text || pendingSend.path !== path || pendingSend.reply !== reply) {
    const words = crypto.getRandomValues(new Uint32Array(4));
    pendingSend = { text, path, reply, client: [...words].join('-') };
  }
  let m;
  const feedback = $('#send-feedback');
  feedback.hidden = true;
  try {
    m = await post(path + '/messages', { text, reply, client: pendingSend.client });
  } catch (error) {
    if (form.isConnected && path === chatPath()) {
      if (input.value === value) {
        form.failedValue = value;
        $('span', feedback).textContent = error.message;
        feedback.hidden = false;
        input.focus({ preventScroll: true });
      } else report(error);
    }
    return;
  }
  pendingSend = null;
  if (saved.get(key) === value) saved.set(key, null);
  if (path !== chatPath() || S.app !== 'chat' || !form.isConnected) return;
  if (input.value === value) {
    input.value = '';
    saved.set(key, null);
  }
  if ((S.reply?.id || 0) === reply) S.reply = null;
  showReply();
  resizeComposer();
  if (S.query) {
    S.query = '';
    $('#searchbar').hidden = true;
    await loadMessages();
  } else if (S.messages.at(-1)?.id + 1 === m.id) {
    appendMessages([m]);
  } else if (!S.messages.some((item) => item.id === m.id)) await receiveMessages(m.id);
  if (path === chatPath() && $('#log')) {
    const log = $('#log');
    log.scrollTop = 0;
    markRead();
    if (
      !modal.open &&
      !liveWindow?.open &&
      (document.activeElement === document.body || form.contains(document.activeElement))
    )
      input.focus({ preventScroll: true });
  }
}
const chatActions = {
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
  rooms: () =>
    S.space.peer
      ? switcher()
      : show(
          tr('Channels'),
          `<div id="channel-picker" class="picker">${S.rooms.map(channelLink).join('')}</div><div class="picker">${directList()}</div>` +
            button('new-room', tr('Create channel'), 'plus')
        ),
  room: (id) => go('chat', S.sid, id),
  older: () => loadMessages('older'),
  'search-chat': () => {
    $('#searchbar').hidden = false;
    $('#searchbar input').focus();
  },
  'clear-search': () => {
    S.query = '';
    $('#searchbar').hidden = true;
    $('#searchbar input').value = '';
    return loadMessages();
  },
  'message-options': (id, el) => options(id, el),
  'retry-message': () => $('.composer')?.requestSubmit(),
  'original-message': (id) => {
    const node = $('#log [data-msg="' + id + '"]');
    if (!node) return openFoundMessage({ room: S.rid, id }, S.sid);
    closeModal();
    node.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
    node.classList.add('found');
    clearTimeout(node.highlightTimer);
    node.highlightTimer = setTimeout(() => node.classList.remove('found'), 1700);
  },
  reply: (id) => {
    S.reply = S.messages.find((m) => m.id === id);
    closeModal();
    showReply();
    $('.composer textarea').focus({ preventScroll: true });
  },
  'cancel-reply': () => {
    S.reply = null;
    showReply();
    $('.composer textarea')?.focus({ preventScroll: true });
  },
  'copy-message': (id) => {
    closeModal();
    return copy(
      S.messages.find((m) => m.id === id)?.text || '',
      $('#log [data-msg="' + id + '"] [data-action=message-options]')
    );
  },
  react: async (id, el) => {
    closeModal();
    await post(base() + '/messages/' + id + '/react', { emoji: el.dataset.emoji });
    await loadMessages('refresh');
  },
  'edit-message': (id) =>
    show(
      tr('Edit message'),
      form(
        'edit-message',
        area(tr('Message'), 'text', S.messages.find((m) => m.id === id)?.text, 8000, 'required'),
        tr('Save changes'),
        `data-id="${id}"`
      )
    ),
  'delete-message': (id) =>
    confirmAction(
      tr('Delete message?'),
      tr('It will disappear for everyone in this channel. Shared files and events stay in their own apps.'),
      tr('Delete'),
      'remove-message',
      id
    ),
  'remove-message': async (id) => {
    await api(base() + '/messages/' + id, 'DELETE');
    closeModal();
    await loadMessages('refresh');
  },
  'event-from': (id) => eventForm(null, S.messages.find((m) => m.id === id)?.text || ''),
};
