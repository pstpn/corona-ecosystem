'use strict';

// Requests for different messages and reactions are independent. Consecutive
// taps on the same mark share one request and keep only the latest intent.
const reactionWrites = new Map();
const reactionReads = new Map();
const reactionKey = (id, emoji) => draftKey() + ':' + id + ':' + emoji;

function reactionButtons(message, picker = false) {
  const members = new Map();
  for (const entry of message.reactions) {
    if (!members.has(entry.emoji)) members.set(entry.emoji, new Set());
    members.get(entry.emoji).add(entry.user);
  }
  return reactionIcons
    .map(({ id, emoji, label, tint, path }) => {
      const people = members.get(emoji) || new Set();
      const pending = reactionWrites.size && reactionWrites.get(reactionKey(message.id, emoji));
      if (pending) {
        if (pending.selected) people.add(S.user.id);
        else people.delete(S.user.id);
      }
      const count = people.size;
      if (!picker && !count) return '';
      const mine = people.has(S.user.id);
      const name = tr(label);
      const title = picker ? name : [...people].map((user) => person(user).name).join(', ');
      const number = !picker && count > 1 ? '<span>' + count + '</span>' : '';
      return `<button type="button" class="reaction-mark" data-mark="${id}" data-id="${message.id}"
      data-emoji="${emoji}" data-action="react" aria-pressed="${mine}" ${S.space.paused ? 'disabled' : ''}
      aria-label="${esc(name + (picker ? '' : ' · ' + count))}" title="${esc(title)}" style="--mark:${tint}">
      <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>${number}</button>`;
    })
    .join('');
}

function repaintReactions(item, mark, selected) {
  const row = $('#log [data-msg="' + item.id + '"]');
  if (!row) return;
  const body = $('.body', row);
  const html = reactionButtons(item);
  let group = $('.reactions', body);
  const log = row.closest('#log');
  const anchor = readingPosition(log);
  if (!html) {
    if (group?.contains(document.activeElement))
      $('[data-action=message-options]', row).focus({ preventScroll: true });
    group?.remove();
  } else {
    if (!group) {
      group = document.createElement('div');
      group.className = 'reactions';
      body.append(group);
    }
    const prior = group.innerHTML;
    const rows = document.createElement('template');
    rows.innerHTML = html;
    if (prior === rows.innerHTML) return;
    replaceContent(group, html);
    if (mark) pulseReactions(body, [mark], selected);
  }
  if (anchor) restoreReading(log, anchor);
}

function clearReactionRequests() {
  for (const entry of [...reactionWrites.values(), ...reactionReads.values()]) entry.controller.abort();
  reactionWrites.clear();
  reactionReads.clear();
}

// The event contains only an ID. Fetch the one visible row, retaining DOM,
// text selection and playback for every other message, including older pages.
async function refreshReaction(id) {
  if (!S.messages.some((m) => m.id === id)) return;
  const key = draftKey();
  const prior = reactionReads.get(id);
  if (prior?.room === key) {
    prior.dirty = true;
    return;
  }
  prior?.controller.abort();
  const read = { room: key, controller: new AbortController() };
  reactionReads.set(id, read);
  try {
    do {
      read.dirty = false;
      const data = await api(
        chatPath() + '/messages?after=' + (id - 1) + '&before=' + (id + 1),
        'GET',
        undefined,
        { signal: read.controller.signal }
      );
      if (read.controller.signal.aborted || S.app !== 'chat' || !S.user || key !== draftKey()) return;
      const item = S.messages.find((m) => m.id === id);
      const next = data.messages.find((m) => m.id === id);
      if (!item || !next) return;
      if (JSON.stringify(item.reactions) === JSON.stringify(next.reactions)) continue;
      const changed = next.reactions.find(
        (n) => !item.reactions.some((e) => e.emoji === n.emoji && e.user === n.user)
      );
      item.reactions = next.reactions;
      const pending = changed && reactionWrites.has(reactionKey(id, changed.emoji));
      if (!pending) repaintReactions(item, changed?.emoji);
    } while (read.dirty);
  } finally {
    if (reactionReads.get(id) === read) reactionReads.delete(id);
  }
}

function toggleReaction(id, button) {
  setReaction(id, button.dataset.emoji, button.getAttribute('aria-pressed') !== 'true');
}

function quickHeart(id) {
  const item = messageForAction(id);
  if (!item || modal.open || liveWindow?.open || document.hidden) return;
  const { emoji } = reactionIcons.find((symbol) => symbol.id === 'heart');
  const mine =
    reactionWrites.get(reactionKey(id, emoji))?.selected ??
    item.reactions.some((entry) => entry.user === S.user.id && entry.emoji === emoji);
  setReaction(id, emoji, !mine);
}

function setReaction(id, emoji, selected) {
  const item = messageForAction(id);
  if (!item || pendingNavigation || S.space.paused || S.app !== 'chat') return;
  const key = reactionKey(id, emoji);
  const pending = reactionWrites.get(key);
  const state = pending || { controller: new AbortController() };
  state.selected = selected;
  reactionWrites.set(key, state);
  if (modal.open) closeModal();
  repaintReactions(item, emoji, selected);
  if (pending) return;
  const path = base() + '/messages/' + id + '/react';
  const account = S.user.id;
  const here = () => S.user?.id === account && S.app === 'chat' && key === reactionKey(id, emoji);
  async function commit() {
    const { signal } = state.controller;
    let verify = false;
    try {
      for (;;) {
        const sent = state.selected;
        const result = await api(path, 'POST', { emoji, selected: sent }, { signal });
        verify = typeof result.selected !== 'boolean';
        if (signal.aborted) return;
        if (here()) {
          const current = S.messages.find((m) => m.id === id);
          if (current) {
            const peers = current.reactions.filter((e) => e.emoji !== emoji || e.user !== account);
            if (result.selected ?? sent) peers.push({ emoji, user: account });
            current.reactions = peers;
          }
        }
        if (state.selected === sent) break;
      }
    } catch (error) {
      verify = true;
      if (here() && !signal.aborted) report(error);
    } finally {
      if (reactionWrites.get(key) === state) reactionWrites.delete(key);
      if (here() && !signal.aborted) {
        const current = S.messages.find((m) => m.id === id);
        if (current) repaintReactions(current);
        if (verify && !reactionReads.has(id)) await refreshReaction(id);
      }
    }
  }
  commit().catch(report);
}
