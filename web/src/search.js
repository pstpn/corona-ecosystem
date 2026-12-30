'use strict';
const kinds = {
  all: tr('All'),
  message: tr('Messages'),
  file: tr('Files'),
  event: tr('Events'),
  person: tr('People'),
  channel: tr('Channels'),
};
const kindMarks = { message: 'chat', file: 'drive', event: 'events', person: 'user', channel: 'hash' };
function openLens() {
  if (!S.space || liveWindow?.open) return;
  const sid = S.sid;
  const context = workspaceContext();
  show(
    tr('Search') + ' · ' + S.space.name,
    `<div class="lens-query">${icon('search', 20)}<input type="search" aria-label="${tr('Search this space')}" maxlength="180" placeholder="${tr('Search this space')}" autocomplete="off" enterkeyhint="search"></div>
 <div class="lens-info">
   <button class="lens-toggle" type="button" aria-controls="lens-options" aria-expanded="false">${icon('filter', 17)}<span>${tr('Filters')}<small></small></span>${icon('down', 14)}</button>
   <button class="tool lens-reset" type="button" aria-label="${tr('Reset filters')}" title="${tr('Reset filters')}" hidden>${icon('close', 17)}</button>
   <span class="lens-count" role="status"></span>
 </div>
 <div id="lens-options">
 <div class="lens-filters" role="group" aria-label="${tr('Result type')}">${Object.entries(kinds)
   .map(([k, v]) => `<button data-kind="${k}" aria-pressed="${k === 'all'}">${v}</button>`)
   .join('')}</div>
 <label><input type="checkbox" id="use-related">${tr('Related matches')}</label>
 ${S.app === 'chat' && $('.top .chat-head') ? button('search-chat', tr('Search this channel'), 'findMessage', 'bare') : ''}
 </div>
 <div class="lens-results"></div>
 <details class="lens-meta"><summary>${tr('How search works')}</summary><p>${tr('Search stays in this space. Related matches use similar spellings and words that occur together. Turn them off to search for direct terms only. Text files include up to 32 KiB of content.')}</p><output></output></details>`,
    'lens',
    'search'
  );
  const input = $('.lens-query input', modal),
    list = $('.lens-results', modal),
    notice = $('.lens-count', modal),
    toggle = $('.lens-toggle', modal),
    reset = $('.lens-reset', modal),
    options = $('#lens-options', modal),
    related = $('#use-related', modal);
  input.value = context.search?.query || '';
  related.checked = context.search?.related ?? true;
  let kind = context.search?.kind || 'all',
    turn = 0,
    timer,
    controller,
    hits = [],
    completedQuery = '';
  const output = $('.lens-meta output', modal);
  const current = () => modal.open && list.isConnected && S.sid === sid;
  const expanded = () => toggle.getAttribute('aria-expanded') === 'true';
  function filters(visible) {
    toggle.setAttribute('aria-expanded', String(visible));
    options.classList.toggle('expanded', visible);
    if (visible) $('[aria-pressed=true]', options).focus({ preventScroll: true });
  }
  function selection() {
    const active = kind !== 'all' || !related.checked;
    const mode = related.checked ? tr('Include related') : tr('Direct matches only');
    const label = kind !== 'all' ? kinds[kind] : input.value.trim() || active ? mode : '';
    $('small', toggle).textContent = label;
    toggle.setAttribute('aria-description', label === mode ? kinds[kind] : mode);
    toggle.classList.toggle('selected', active);
    reset.hidden = !active;
    for (const b of $$('[data-kind]', options))
      b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
  }
  function choose(row) {
    if (!current()) return;
    if (row.kind === 'file') {
      go('drive', sid, 0, false, { type: 'file', id: row.id }).catch(report);
    } else if (row.kind === 'event') {
      go('events', sid, 0, false, { type: 'event', id: row.id }).catch(report);
    } else if (row.kind === 'channel') go('chat', sid, row.id).catch(report);
    else if (row.kind === 'person') {
      if (S.space.peer) go('chat', sid).catch(report);
      else if (row.id === S.user.id) settings();
      else
        show(
          row.title,
          `<p>${esc(row.detail)}</p>${button('direct', tr('Open direct conversation'), 'chat', 'primary', row.id)}`
        );
    } else if (row.kind === 'message') openFoundMessage(row, sid).catch(report);
  }
  function render() {
    const pictures = new Set(S.files.filter(isPicture).map((file) => file.id));
    const re = input.value
      .trim()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2)
      .slice(0, 12);
    const paint = (s) =>
      re.length
        ? String(s)
            .split(new RegExp('(' + re.join('|') + ')', 'giu'))
            .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
            .join('')
        : esc(s);
    list.innerHTML = hits.length
      ? hits
          .map(
            (item, i) => `<button class="lens-hit" data-index="${i}" data-type="${item.kind}">
      <span class="lens-icon">${
        item.kind === 'file' && pictures.has(item.id)
          ? `<img alt="" loading="lazy" src="${fileURL(item.id, true)}">`
          : icon(kindMarks[item.kind])
      }</span>
      <span class="grow"><b>${paint(item.title)}</b>
       ${item.detail ? `<small>${paint(item.detail)}</small>` : ''}</span>
      <span class="lens-extra${item.related ? ' related' : ''}">${item.related ? tr('Related') : item.kind === 'message' ? '#' + esc(S.rooms.find((r) => r.id === item.room)?.name ?? 'chat') : kinds[item.kind]}</span>
    </button>`
          )
          .join('')
      : blank('search', tr('No matches'), tr('Try fewer words or choose another category.'));
    list.scrollTop = 0;
  }
  function search(attempt = 0) {
    if (!attempt && pendingNavigation?.dialog?.contains(list)) cancelNavigation();
    clearTimeout(timer);
    controller?.abort();
    const seq = ++turn,
      query = input.value.trim();
    context.search = { query: input.value, kind, related: related.checked };
    output.textContent = '';
    if (!query) {
      notice.textContent = '';
      completedQuery = '';
      list.removeAttribute('aria-busy');
      hits = [];
      list.innerHTML = `<div class="lens-quick"><h3>${tr('Jump to a channel')}</h3>${S.rooms
        .slice(0, 5)
        .map((r) => channelLink(r))
        .join('')}</div>`;
      return;
    }
    if (!attempt) {
      // Category and related-match changes can narrow the visible results
      // immediately. Never leave a result from a different query tappable.
      hits =
        completedQuery === query
          ? hits.filter((hit) => (kind === 'all' || hit.kind === kind) && (related.checked || !hit.related))
          : [];
      if (hits.length) render();
      else list.replaceChildren();
      list.setAttribute('aria-busy', 'true');
      notice.textContent = tr('Searching…');
    }
    timer = setTimeout(
      async () => {
        if (!current() || turn !== seq) return;
        try {
          controller = new AbortController();
          const data = await api(
            base() + '/search',
            'POST',
            { query, kind, related: related.checked },
            { signal: controller.signal }
          );
          if (!current() || turn !== seq) return;
          completedQuery = query;
          hits = data.results;
          notice.textContent =
            (data.total > hits.length
              ? tr('First') + ' ' + hits.length + (lang === 'ru' ? ' из ' : ' of ')
              : '') + number(data.total, 'match', 'matches');
          const c = data.coverage;
          output.textContent = `${data.documents} ${lang === 'ru' ? 'записей' : 'items'} · ${c.probed} ${lang === 'ru' ? 'из' : 'of'} ${c.shards} ${lang === 'ru' ? 'шардов' : 'shards'} · ${(data.elapsedMicros / 1000).toFixed(1)} ${tr('ms on the server.')} ${c.source === 'phrases' ? tr('The host provided a phrase set.') : tr('Term groups come from the content of this space.')}${c.limited ? ' ' + tr('Index capacity reached. Older items may be missing.') : ''}`;
          if (c.limited) notice.textContent += lang === 'ru' ? ' · часть индекса' : ' · partial index';
          if (c.vectors === 'indexing' && attempt < 5) {
            if (!hits.length) notice.textContent = tr('Indexing related results…');
            timer = setTimeout(
              () => {
                if (current() && turn === seq && document.activeElement === input) search(attempt + 1);
              },
              400 * (attempt + 1)
            );
          }
          if (c.vectors === 'ready')
            output.textContent += ' ' + tr('Multilingual search is available on this server.');
          if (c.vectors === 'unavailable')
            output.textContent += ' ' + tr('Only word matches are available right now.');
          render();
        } catch (error) {
          if (current() && turn === seq) notice.textContent = error.message;
        } finally {
          if (current() && turn === seq) list.removeAttribute('aria-busy');
        }
      },
      attempt ? 0 : 95
    );
  }
  disposeDialog = () => {
    clearTimeout(timer);
    controller?.abort();
  };
  selection();
  input.oninput = () => {
    selection();
    search();
  };
  input.onfocus = () => filters(false);
  related.onchange = () => {
    selection();
    search();
  };
  if (!matchMedia('(pointer:coarse)').matches || !document.documentElement.hasAttribute('data-pointer'))
    input.focus({ preventScroll: true });
  input.select();
  toggle.onclick = () => filters(!expanded());
  reset.onclick = () => {
    kind = 'all';
    related.checked = true;
    filters(false);
    selection();
    toggle.focus({ preventScroll: true });
    search();
  };
  $('.lens-filters', modal).onclick = (e) => {
    const btn = e.target.closest('button[data-kind]');
    if (!btn) return;
    kind = btn.dataset.kind;
    selection();
    if (expanded()) {
      filters(false);
      toggle.focus({ preventScroll: true });
    }
    search();
  };
  list.onclick = (e) => {
    const el = e.target.closest('.lens-hit');
    if (el) choose(hits[Number(el.dataset.index)]);
  };
  $('.modal-body', modal).onkeydown = (e) => {
    if (e.isComposing) return;
    if (options.contains(e.target)) return;
    const items = $$('.lens-hit,.channel', list);
    if (e.key === 'Enter' && e.target === input && items.length) {
      e.preventDefault();
      items[0].click();
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    if (i === 0 && e.key === 'ArrowUp') input.focus();
    else items[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  };
  search();
}
async function openFoundMessage(item, sid) {
  if (S.app === 'chat' && S.sid === sid && S.rid === item.room && !S.query) {
    cancelNavigation();
    closeModal();
  } else if ((await go('chat', sid, item.room)) !== turn) return;
  if (S.sid !== sid || S.rid !== item.room || modal.open || liveWindow?.open) return;
  let node = $('#log [data-msg="' + item.id + '"]');
  if (!node) {
    const current = trackView();
    const path = chatPath();
    const { messages } = await api(path + '/messages?before=' + (item.id + 1));
    if (!current() || path !== chatPath() || S.app !== 'chat') return;
    const result = messages.find((m) => m.id === item.id);
    if (!result) {
      notify(tr('Message was removed.'));
      return;
    }
    show(
      tr('From #') + room().name,
      `<div class="message-context">${messages
        .slice(-4)
        .map((m, index, list) => messageRow(m, list[index - 1]))
        .join('')}</div>${button('close', tr('Back to latest'), 'arrow', 'primary')}`,
      'context-dialog'
    );
    contextMessages.set($('.modal-body', modal), messages.slice(-4));
    const videos = new AbortController();
    watchVideoNotes($('.message-context', modal), videos.signal);
    disposeDialog = () => videos.abort();
    node = $('[data-msg="' + item.id + '"]', modal);
  }
  if (node) {
    node.scrollIntoView({ block: 'center' });
    markFoundMessage(node);
  }
}
function markFoundMessage(node) {
  node.classList.add('found');
  clearTimeout(node.highlightTimer);
  node.highlightTimer = setTimeout(() => node.classList.remove('found'), 950);
}
document.addEventListener('keydown', (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    e.key.toLowerCase() === 'k' &&
    S.space &&
    !liveWindow?.open &&
    !modal.open
  ) {
    e.preventDefault();
    openLens();
  }
});
