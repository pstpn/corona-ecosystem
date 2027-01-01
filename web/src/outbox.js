'use strict';

// The send snapshot is independent of the next draft. All pending and failed
// requests share the room-scoped map cleared by logout and loss of access.
function alreadySending(form, text) {
  const pending = outgoing.get(form.dataset.room)?.pending;
  return !!pending?.some((item) => item.text === text && item.reply === (S.reply?.id || 0));
}

function beginDelivery(form) {
  const key = form.dataset.room;
  const input = form.elements.text;
  const value = input.value;
  const text = value.trim();
  const reply = S.reply?.id || 0;
  const state = outgoing.get(key) || { pending: [], failed: [] };
  if (!state.retry && (!text || alreadySending(form, text))) return;
  const attempt = state.retry ||
    state.failed.find((a) => a.text === text && a.reply === reply) || {
      text,
      reply,
      client: [...crypto.getRandomValues(new Uint32Array(4))].join('-'),
      quote: S.reply?.name,
    };
  state.failed = state.failed.filter((item) => item !== attempt);
  attempt.current = trackView();
  attempt.query = S.query;
  const log = $('#log');
  attempt.reading = readingPosition(log);
  state.pending.push(attempt);
  outgoing.set(key, state);
  attempt.ownsDraft = (!state.retry || attempt.ownsDraft) && text === attempt.text && reply === attempt.reply;
  if (attempt.ownsDraft) {
    // Leave the durable draft intact until the server acknowledges this POST.
    attempt.value = value;
    rememberDraft();
    input.value = '';
  }
  resizeComposer();
  if (state.retry) restoreReading(log, attempt.reading);
  else log.scrollTop = 0;
  return attempt;
}

function releaseDeliveryDraft(form) {
  const state = outgoing.get(form?.dataset.room);
  if (!state) return;
  const owner = state.pending.find((item) => item.ownsDraft);
  if (owner) owner.ownsDraft = false;
  for (const failed of state.failed) failed.ownsDraft = false;
  return owner;
}

// Even retyping the same words while waiting creates a different draft.
document.addEventListener(
  'input',
  (event) => {
    if (!event.target.matches('.composer textarea') || editingMessage(event.target.form)) return;
    const owner = releaseDeliveryDraft(event.target.form);
    // The old reply can be cancelled until typing starts. A newly selected
    // quote, even of the same original, belongs to the new draft.
    if (owner?.reply && owner.reply === S.reply?.id) {
      S.reply = null;
      showReply();
    }
  },
  true
);

function failDelivery(state, attempt, error, here) {
  const missing = attempt.reply && error.message === tr('That reply is no longer available.');
  if (!missing || !attempt.ownsDraft) {
    attempt.missing = missing;
    attempt.error = missing
      ? tr('Original message deleted')
      : error.code >= 400 && error.code < 500
        ? tr('Not sent')
        : tr('Delivery not confirmed');
    state.failed.push(attempt);
  }
  if (!here) return;
  const field = $('.composer textarea');
  if (!field || editingMessage(field.form)) return;
  if (attempt.ownsDraft && !field.value && (S.reply?.id || 0) === attempt.reply) field.value = attempt.value;
  if (missing && S.reply?.id === attempt.reply) {
    S.reply = { id: attempt.reply, state: 'missing' };
    showReply();
  }
}

function showDeliveryError(form, state, failed) {
  const feedback = $('#send-feedback');
  const retry = $('button', feedback);
  const input = form.elements.text;
  form.failedValue = input.value;
  const same = input.value.trim() === failed.text && (S.reply?.id || 0) === failed.reply;
  const summary = same ? failed.error : failed.error + ' · ' + maxText(failed.text, 48);
  const label = $('span', feedback);
  if (label.textContent !== summary) label.textContent = summary;
  retry.textContent = failed.missing ? tr('Edit') : tr('Retry');
  retry.disabled = !!(
    pendingNavigation ||
    S.space.paused ||
    S.reply?.state ||
    (failed.missing && (input.value || S.reply))
  );
  retry.onclick = (event) => {
    // A retry is for the failed payload, even when another draft is visible.
    event.stopPropagation();
    if (
      !form.isConnected ||
      editingMessage(form) ||
      pendingNavigation ||
      form.dataset.room !== draftKey() ||
      outgoing.get(form.dataset.room) !== state ||
      state.failed[0] !== failed
    )
      return;
    if (failed.missing) {
      if (input.value || S.reply) return;
      state.failed.shift();
      input.value = failed.value;
      setReply({ id: failed.reply, state: 'missing' });
      resizeComposer();
      input.focus({ preventScroll: true });
      return;
    }
    state.retry = failed;
    try {
      form.requestSubmit();
    } finally {
      delete state.retry;
    }
  };
  feedback.hidden = false;
}

function renderOutbox(form) {
  const box = $('#outbox');
  if (!box || !S.user || form.dataset.room !== draftKey()) return;
  const state = outgoing.get(form.dataset.room);
  const pending = state?.pending || [];
  const attempt = pending.find((item) => item.ownsDraft);
  const input = form.elements.text;
  const feedback = $('#send-feedback');
  form.toggleAttribute('data-sending', !!pending.length);
  if (state?.failed.length && !S.space.paused) showDeliveryError(form, state, state.failed[0]);
  else if (!feedback.hidden) {
    feedback.hidden = true;
    $('button', feedback).onclick = null;
  }
  if (attempt && (S.reply?.id || 0) !== attempt.reply) {
    // Cancelling the quote while waiting preserves the text as an unquoted draft.
    if (!input.value && attempt.reply && !S.reply) input.value = attempt.value;
    attempt.ownsDraft = false;
    rememberDraft();
  }
  if (attempt?.ownsDraft && input.value === attempt.value) input.value = '';
  // Keep the remaining bubbles mounted when the first one is confirmed.
  const rows = new Map([...box.children].map((row) => [row.dataset.client, row]));
  if (!S.space.paused)
    for (const item of pending) {
      if (item.seen) continue;
      let row = rows.get(item.client);
      if (!row) {
        row = document.createElement('div');
        row.dataset.client = item.client;
        row.className = 'outbox-pill';
        row.innerHTML =
          (item.quote
            ? `<span class="outbox-quote trim">${icon('reply', 14)}${esc(item.quote)}</span>`
            : '') +
          '<span dir="auto" class="outbox-text"></span>' +
          `<span role="status">${icon('clock', 15)}<span class="sr-status">${tr('Sending…')}</span></span>`;
        $('.outbox-text', row).textContent = item.text;
        box.append(row);
      }
      if (item.legacy && !row.hasAttribute('data-compact')) {
        row.setAttribute('data-compact', '');
        $('.outbox-text', row).textContent = '';
      }
      rows.delete(item.client);
    }
  for (const row of rows.values()) row.remove();
  box.hidden = !box.childElementCount;
}

// Only the author's client key or the returned message ID proves delivery.
// Older servers omit the key. Fold the preview into a status if a possible
// echo arrives, but never accept it or merge two messages by their text.
function reconcileOutbox(row) {
  if (!S.user || S.app !== 'chat') return 0;
  const state = outgoing.get(draftKey());
  if (!state) return 0;
  const form = $('.composer');
  const box = $('#outbox');
  if (!form || !box || form.dataset.room !== draftKey()) return 0;
  const own = (m) => m.user === S.user.id && m.room === S.rid && !m.source;
  // The opposite race is possible as well: the transport fails first, and
  // the server confirms the exact message later. Preserve any newer draft.
  if (state.failed.length) {
    const delivered = new Set(
      S.messages
        .filter(own)
        .map((m) => m.client)
        .filter(Boolean)
    );
    const field = form.elements.text;
    const confirmed = state.failed.filter((item) => delivered.has(item.client));
    if (confirmed.length) {
      state.failed = state.failed.filter((item) => !delivered.has(item.client));
      if (
        !editingMessage(form) &&
        confirmed.some(
          (item) => item.ownsDraft && item.value === field.value && item.reply === (S.reply?.id || 0)
        )
      ) {
        field.value = '';
        setReply(null);
      }
      updateSendButton();
    }
  }
  let changed = false,
    moving;
  for (const attempt of state.pending) {
    if (attempt.seen || (!attempt.confirm && !attempt.id && !attempt.error)) continue;
    const match = S.messages.find((m) => own(m) && (m.id === attempt.id || m.client === attempt.client));
    if (match) {
      attempt.seen = match;
      attempt.confirm?.(match);
      if (Number(row?.dataset.msg) === match.id) moving = attempt;
    } else if (
      attempt.confirm &&
      !attempt.legacy &&
      S.messages.some((m) => own(m) && !m.client && m.id > attempt.after && m.text === attempt.text)
    ) {
      attempt.legacy = true;
      moving = attempt;
    } else continue;
    changed = true;
  }
  if (!changed) return 0;
  const log = $('#log');
  const anchor = readingPosition(log);
  const pill = moving && $(`[data-client="${moving.client}"]`, box);
  const height = pill ? pill.offsetHeight + (parseFloat(getComputedStyle(pill).marginBottom) || 0) : 0;
  const elapsed =
    height && pill.getAnimations().find((run) => run.animationName === 'outbox-lift')?.currentTime;
  renderOutbox(form);
  restoreReading(log, anchor);
  if (row?.classList.contains('outgoing') && height) {
    row.setAttribute('data-delivered', '');
    // Continue the same entrance after acknowledgement, even for a slow response.
    if (elapsed != null) row.style.setProperty('--send-offset', -elapsed + 'ms');
    return height;
  }
  return 0;
}
