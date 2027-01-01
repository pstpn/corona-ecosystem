'use strict';

// Editing borrows the current composer. Keep the original text and selection
// on this exact form so neither is written to another room's draft.
const edits = new WeakMap();
const editingMessage = (form) => !!form && edits.has(form);

function updateEditButton(form) {
  const state = edits.get(form);
  if (!state) return false;
  const text = form.elements.text.value.trim();
  $('.send-btn', form).disabled = !!(
    state.pending ||
    form.dataset.busy ||
    pendingNavigation?.panel ||
    S.space.paused ||
    form.dataset.room !== draftKey() ||
    !text ||
    text === state.original ||
    [...text].length > 8000
  );
  return true;
}

function startMessageEdit(id) {
  const form = $('.composer');
  const message = messageForAction(id);
  if (!form || pendingNavigation || form.dataset.busy || outgoing.get(form.dataset.room)?.pending.length)
    return;
  if (!message) return notify(tr('Message was removed.'));
  if (!mayEditMessage(message)) return;
  const previous = edits.get(form);
  if (previous && previous.id !== id) return notify(tr('Finish editing the current message first.'));
  const trigger = popoverOwner;
  closeModal();
  const field = form.elements.text;
  if (!previous) {
    edits.set(form, {
      id,
      trigger,
      original: message.text,
      edited: message.edited || 0,
      draft: field.value,
      start: field.selectionStart,
      end: field.selectionEnd,
      feedbackHidden: $('#send-feedback').hidden,
    });
    form.dataset.edit = String(id);
    $('#send-feedback').hidden = true;
    $('#reply-bar').hidden = true;
    const label = $('#edit-bar');
    label.hidden = false;
    label.innerHTML =
      icon('edit', 17) +
      '<span class="trim">' +
      tr('Edit message') +
      '</span>' +
      tool('cancel-edit', tr('Cancel edit'), 'close');
    $('[data-action=upload]', form).hidden = true;
    const save = $('.send-btn', form);
    save.innerHTML = icon('check', 22);
    save.setAttribute('aria-label', tr('Save'));
    field.setAttribute('aria-label', tr('Edit message'));
    field.value = message.text;
    field.setSelectionRange(field.value.length, field.value.length);
    resizeComposer();
    bounceMessagePart(label);
  }
  field.focus({ preventScroll: true });
}
function finishMessageEdit(form, focus = true) {
  const state = edits.get(form);
  if (!state || !form.isConnected) return;
  edits.delete(form);
  delete form.dataset.edit;
  form.voiceAfter = performance.now() + 420;
  const field = form.elements.text;
  field.readOnly = false;
  field.value = state.draft;
  field.setSelectionRange(state.start, state.end);
  field.setAttribute('aria-label', tr('Message'));
  $('[data-action=upload]', form).hidden = false;
  const send = $('.send-btn', form);
  send.innerHTML = icon('send', 21);
  send.setAttribute('aria-label', tr('Send message'));
  const label = $('#edit-bar');
  label.hidden = true;
  label.replaceChildren();
  $('#reply-bar').hidden = false;
  showReply();
  resizeComposer();
  $('#send-feedback').hidden = state.feedbackHidden;
  if (!focus || modal.open || liveWindow?.open) return;
  const target =
    state.trigger?.isConnected && document.documentElement.dataset.pointer !== 'touch'
      ? state.trigger
      : field;
  target.focus({ preventScroll: true });
}

async function saveMessageEdit(form) {
  const state = edits.get(form);
  if (
    !state ||
    state.pending ||
    !form.isConnected ||
    form.dataset.room !== draftKey() ||
    pendingNavigation ||
    S.space.paused
  )
    return;
  const field = form.elements.text;
  const text = field.value.trim();
  if (!text || text === state.original || [...text].length > 8000) return;
  const same = () => form.isConnected && edits.get(form) === state && form.dataset.room === draftKey();
  const current = S.messages.find((m) => m.id === state.id);
  if (current && current.text === text) return finishMessageEdit(form);
  if (
    current &&
    (!mayEditMessage(current) || current.text !== state.original || (current.edited || 0) !== state.edited)
  )
    return notify(tr('Message changed. Reopen it to edit.'));
  state.pending = true;
  field.readOnly = true;
  try {
    await api(base() + '/messages/' + state.id, 'PATCH', { text, previousEdit: state.edited });
    if (!same()) return;
    finishMessageEdit(form);
    await loadMessages('refresh');
  } catch (error) {
    if (!same()) return;
    if (error.code === 404) {
      notify(tr('Message was removed.'));
      return;
    }
    notify(error.code === 409 ? tr('Message changed. Reopen it to edit.') : tr('Couldn’t save changes.'));
  } finally {
    if (same()) {
      field.readOnly = false;
      state.pending = false;
    }
  }
}
