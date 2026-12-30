'use strict';

// The send snapshot is independent of the next draft. All pending and failed
// requests share the room-scoped map cleared by logout and loss of access.
function beginDelivery(form) {
  const key = form.dataset.room;
  const input = form.elements.text;
  const value = input.value;
  const text = value.trim();
  const reply = S.reply?.id || 0;
  const state = outgoing.get(key) || { failed: [] };
  if (state.sending || (!state.retry && !text)) return;
  const attempt = state.retry ||
    state.failed.find((a) => a.text === text && a.reply === reply) || {
      text,
      reply,
      client: [...crypto.getRandomValues(new Uint32Array(4))].join('-'),
      after: S.messages.at(-1)?.id || 0,
    };
  state.failed = state.failed.filter((item) => item !== attempt);
  state.sending = attempt;
  outgoing.set(key, state);
  attempt.ownsDraft = (!state.retry || attempt.ownsDraft) && text === attempt.text && reply === attempt.reply;
  if (attempt.ownsDraft) {
    // Leave the durable draft intact until the server acknowledges this POST.
    attempt.value = value;
    rememberDraft();
    input.value = '';
  }
  resizeComposer();
  reconcileOutbox();
  return attempt;
}

// Even retyping the same words while waiting creates a different draft.
document.addEventListener(
  'input',
  (event) => {
    if (!event.target.matches('.composer textarea')) return;
    const state = outgoing.get(event.target.form.dataset.room);
    if (state?.sending) state.sending.ownsDraft = false;
    for (const failed of state?.failed || []) failed.ownsDraft = false;
  },
  true
);

function showDeliveryError(form, state, failed) {
  const feedback = $('#send-feedback');
  const retry = $('button', feedback);
  const input = form.elements.text;
  form.failedValue = input.value;
  const same = input.value.trim() === failed.text && (S.reply?.id || 0) === failed.reply;
  const summary = same ? failed.error : failed.error + ' · ' + maxText(failed.text, 48);
  const label = $('span', feedback);
  if (label.textContent !== summary) label.textContent = summary;
  retry.disabled = !!pendingNavigation || !!S.space.paused;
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
  const attempt = state?.sending;
  const input = form.elements.text;
  const feedback = $('#send-feedback');
  form.toggleAttribute('data-sending', !!attempt);
  if (!attempt && state?.failed.length && !S.space.paused) showDeliveryError(form, state, state.failed[0]);
  else if (!feedback.hidden) {
    feedback.hidden = true;
    $('button', feedback).onclick = null;
  }
  if (attempt?.ownsDraft && (S.reply?.id || 0) !== attempt.reply) {
    // Cancelling the quote while waiting preserves the text as an unquoted draft.
    if (!input.value && attempt.reply && !S.reply) input.value = attempt.value;
    attempt.ownsDraft = false;
    rememberDraft();
  }
  if (attempt?.ownsDraft && input.value === attempt.value) input.value = '';
  if (!attempt || attempt.seen || S.space.paused) {
    box.hidden = true;
    if (box.firstChild) box.replaceChildren();
    return;
  }
  if (!box.firstChild) {
    box.innerHTML =
      '<div class="outbox-pill"><span dir="auto" class="outbox-text"></span>' +
      '<span role="status">' +
      icon('clock', 15) +
      tr('Sending…') +
      '</span></div>';
  }
  const preview = $('.outbox-text', box);
  const text = attempt.legacy || input.value.trim() === attempt.text ? '' : attempt.text;
  if (preview.textContent !== text) preview.textContent = text;
  box.toggleAttribute('data-compact', !text);
  box.hidden = false;
}

// Only the author's client key or the returned message ID proves delivery.
// Older servers omit the key. Fold the preview into a status if a possible
// echo arrives, but never accept it or merge two messages by their text.
function reconcileOutbox(row) {
  if (!S.user || S.app !== 'chat') return 0;
  const state = outgoing.get(draftKey());
  if (!state) return 0;
  const attempt = state.sending;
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
  if (!attempt || attempt.seen) return 0;
  const match = S.messages.find((m) => own(m) && (m.id === attempt.id || m.client === attempt.client));
  if (match) {
    attempt.seen = match.id;
    attempt.confirm?.(match);
  } else if (!attempt.legacy && S.messages.some((m) => own(m) && !m.client && m.id > attempt.after))
    attempt.legacy = true;
  else return 0;
  const log = $('#log');
  const anchor = readingPosition(log);
  const height = box.hasAttribute('data-compact') ? 0 : box.offsetHeight;
  const elapsed =
    height &&
    $('.outbox-pill', box)
      ?.getAnimations()
      .find((run) => run.animationName === 'outbox-lift')?.currentTime;
  renderOutbox(form);
  restoreReading(log, anchor);
  if (
    row?.classList.contains('outgoing') &&
    height &&
    (Number(row.dataset.msg) === match?.id || attempt.legacy)
  ) {
    row.setAttribute('data-delivered', '');
    // Continue the same entrance after acknowledgement, even for a slow response.
    if (elapsed != null) row.style.setProperty('--send-offset', -elapsed + 'ms');
    return height - (parseFloat(getComputedStyle(row).marginBlockStart) || 0);
  }
  return 0;
}
