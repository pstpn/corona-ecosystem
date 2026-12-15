'use strict';
const room = () => S.rooms.find((r) => r.id === S.rid);
const chatPath = () => base() + '/rooms/' + S.rid;
const draftKey = () => ['draft', S.user.id, S.sid, S.rid].join('.');
const emojis = ['👍', '❤️', '🔥', '🙌', '😂', '✅'];
function directList() {
  const list = S.spaces.filter((sp) => sp.peer);
  return (
    (list.length ? '<h3>Direct</h3>' : '') +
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
      ? 'You paused this conversation. Open members to resume.'
      : 'The conversation is paused.';
}
function chatPanel() {
  const current = room();
  return `<div class="chat-layout">
  <aside class="room-column">
   ${rowTitle('Chat', S.space.peer ? tool('switch', 'Switch space', 'spaces') : tool('new-room', 'Create channel', 'plus'))}
   <nav class="picker" id="room-list" aria-label="Channels">${S.rooms.map(channelLink).join('')}</nav>
   <div class="picker" id="direct-list">${directList()}</div>
   <div class="side-footer">${button('members', 'Members', 'people', 'bare')}${isOwner() ? button('invite', 'Invite', 'invite', 'bare') : ''}</div>
  </aside>
  <div class="conversation">
    <header class="chat-head">
      <button class="room-title" data-action="rooms">${icon(S.space.peer ? 'lock' : 'hash')}<h1 class="trim">${esc(S.space.peer ? S.space.name : current.name)}</h1>${icon('down', 15)}</button>
      <div class="inline">${tool('audio', 'Start audio call', 'calls')}${tool('video', 'Start video call', 'video')}${tool('search-chat', 'Search this channel', 'search')}${tool('new-event', 'Plan an event', 'events')}${tool('members', 'Show members', 'people')}</div>
    </header>
    <div id="searchbar" hidden><form data-form="search-chat">${icon('search')}<input type="search" aria-label="Search messages" placeholder="Search in #${esc(current.name)}" name="query" maxlength="120"><button class="btn quiet">Search</button>${tool('clear-search', 'Close search', 'close')}</form></div>
    <div id="log" tabindex="0" role="log" aria-label="Channel messages"></div>
    <div class="composer-wrap">
      <p class="hint" id="paused-chat" hidden></p><div id="reply-bar"></div>
      <form class="composer" data-form="message">
       ${tool('upload', 'Share a file', 'plus')}
       <textarea name="text" aria-label="Message" maxlength="8000" rows="1" placeholder="Message #${esc(current.name)}">${esc(saved.get(draftKey()))}</textarea>
       <button class="send-btn" aria-label="Send message">${icon('send', 21)}</button>
      </form>
    </div>
  </div>
  <aside class="chat-context">${contextPanel()}</aside>
 </div>`;
}
function contextPanel() {
  const upcoming = S.events.find((e) => e.end > Date.now());
  return `${rowTitle('In this space', tool('members', 'Members and settings', 'dots'))}
  <button class="members" data-action="members">${stack(S.members)}${number(S.members.length, 'member')}</button>
  ${upcoming ? `<h3>Next event</h3>${eventRow(upcoming)}` : ''}
  <h3>Shared files</h3>${S.files.slice(0, 4).map(fileRow).join('') || '<p class="muted">Attachments will appear here.</p>'}
  ${button('all-files', 'Open Drive', 'arrow', 'bare')}`;
}
function formatText(text) {
  return String(text)
    .split(/(https?:\/\/[^\s<>"']+)/g)
    .map((part, i) =>
      i % 2 ? `<a href="${esc(part)}" target="_blank" rel="noopener noreferrer">${esc(part)}</a>` : esc(part)
    )
    .join('');
}
function messageRow(m) {
  const f = S.files.find((a) => a.id === m.file);
  const e = S.events.find((a) => a.id === m.event);
  const member = { id: m.user, name: m.name };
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
  return `<article class="message" data-msg="${m.id}">
  ${avatar(member, 37)}
  <div class="body">
   <div class="who"><b>${esc(m.name)}</b><time title="${esc(new Date(m.created).toLocaleString())}">${esc(clock(m.created))}</time>${m.edited ? '<small>edited</small>' : ''}</div>
   ${m.reply ? `<div class="quote">${icon('reply', 14)} ${esc(m.replyName)} · ${esc(maxText(m.replyText || 'Attachment', 100))}</div>` : ''}
   ${m.text ? `<div class="words">${formatText(m.text)}</div>` : ''}
   ${attach}
   ${e ? `<div class="attachment">${eventRow(e)}<div class="reaction-line">${voteButtons(e, true)}</div></div>` : ''}
   ${reactions ? `<div class="reactions">${reactions}</div>` : ''}
  </div>
  ${tool('message-options', 'Message actions', 'dots', m.id)}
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
  const closeToEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  let prev = day(last.created);
  for (const item of items) {
    const date = day(item.created);
    if (date !== prev) list.insertAdjacentHTML('beforeend', `<div class="day">${date}</div>`);
    list.insertAdjacentHTML('beforeend', messageRow(item));
    prev = date;
    S.messages.push(item);
  }
  if (closeToEnd) log.scrollTop = log.scrollHeight;
}
function showMessages(toBottom = false) {
  const el = $('#log');
  if (!el) return;
  const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  let prev = '';
  const html = S.messages
    .map((m) => {
      const date = day(m.created),
        line = date === prev ? '' : `<div class="day">${date}</div>`;
      prev = date;
      return line + messageRow(m);
    })
    .join('');
  el.innerHTML = `<div class="scroll-content">${S.more ? button('older', 'Earlier messages', '', 'quiet') : ''}${html || blank(S.query ? 'search' : 'chat', S.query ? 'No results' : 'Start the conversation', S.query ? 'Try another phrase.' : 'Everyone in this space can read this channel.')}</div>`;
  if (toBottom || fromBottom < 80) el.scrollTop = el.scrollHeight;
}
function resizeComposer() {
  const text = $('.composer textarea');
  if (!text) return;
  text.style.height = 'auto';
  text.style.height = Math.min(text.scrollHeight, 140) + 'px';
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
  const h = log.scrollHeight,
    top = log.scrollTop;
  if (!query.has('after')) showMessages(mode === 'latest' || mode === 'sent');
  if (mode === 'older') log.scrollTop = top + log.scrollHeight - h;
  if (
    !S.query &&
    mode !== 'older' &&
    S.messages.length &&
    document.visibilityState === 'visible' &&
    log.scrollHeight - log.scrollTop - log.clientHeight < 100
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
    ? `${icon('reply', 17)}<span class="trim">Replying to ${esc(m.name)} · ${esc(maxText(m.text || 'Attachment', 85))}</span>${tool('cancel-reply', 'Cancel reply', 'close')}`
    : '';
}
function options(id) {
  const m = S.messages.find((m) => m.id === id);
  if (!m) return;
  show(
    'Message actions',
    `<div class="emoji-line">${emojis.map((emoji) => `<button data-id="${id}" data-action="react" data-emoji="${emoji}" aria-pressed="${m.reactions.some((r) => r.user === S.user.id && r.emoji === emoji)}">${emoji}</button>`).join('')}</div>
 <div class="picker">${button('reply', 'Reply', 'reply', 'bare', id)}
 ${m.text ? button('copy-message', 'Copy text', 'copy', 'bare', id) + button('event-from', 'Turn into event', 'events', 'bare', id) : ''}
 ${m.user === S.user.id && m.text ? button('edit-message', 'Edit message', 'edit', 'bare', id) : ''}
 ${allows(m) ? button('delete-message', 'Delete message', 'trash', 'bare red', id) : ''}</div>`
  );
}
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
  const m = await post(path + '/messages', { text, reply, client: pendingSend.client });
  pendingSend = null;
  if (saved.get(key) === value) saved.set(key, null);
  if (path !== chatPath() || S.app !== 'chat' || !form.isConnected) return;
  if (input.value === value) {
    input.value = '';
    saved.set(key, null);
  }
  S.reply = null;
  showReply();
  resizeComposer();
  if (S.query) {
    S.query = '';
    $('#searchbar').hidden = true;
    await loadMessages();
  } else if (!S.messages.some((item) => item.id === m.id)) await loadMessages('new');
  if (path === chatPath() && $('#log')) {
    const log = $('#log');
    log.scrollTop = log.scrollHeight;
    markRead();
    input.focus();
  }
}
const chatActions = {
  'new-room': () =>
    show(
      'Create a channel',
      form(
        'new-room',
        field('Channel name', 'name', { max: 48, hint: 'weekend-plans' }) +
          '<p class="hint">Everyone in this space can read this channel.</p>',
        'Create channel'
      )
    ),
  rooms: () =>
    S.space.peer
      ? switcher()
      : show(
          'Channels',
          `<div id="channel-picker" class="picker">${S.rooms.map(channelLink).join('')}</div><div class="picker">${directList()}</div>` +
            button('new-room', 'Create channel', 'plus')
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
  'message-options': (id) => options(id),
  reply: (id) => {
    S.reply = S.messages.find((m) => m.id === id);
    closeModal();
    showReply();
    $('.composer textarea').focus();
  },
  'cancel-reply': () => {
    S.reply = null;
    showReply();
  },
  'copy-message': (id) => {
    closeModal();
    return copy(S.messages.find((m) => m.id === id)?.text || '');
  },
  react: async (id, el) => {
    closeModal();
    await post(base() + '/messages/' + id + '/react', { emoji: el.dataset.emoji });
    await loadMessages('refresh');
  },
  'edit-message': (id) =>
    show(
      'Edit message',
      form(
        'edit-message',
        area('Message', 'text', S.messages.find((m) => m.id === id)?.text, 8000, 'required'),
        'Save changes',
        `data-id="${id}"`
      )
    ),
  'delete-message': (id) =>
    confirmAction(
      'Delete message?',
      'It will disappear for everyone in this channel. Shared files and events stay in their own apps.',
      'Delete',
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
