'use strict';

// A draft belongs to this account and room. Only its text and the original
// message ID travel across reloads. Quoted content always comes from the room.
const draftKey = () => ['draft', S.user.id, S.sid, S.rid].join('.');
const temporaryDrafts = new Map();
const outgoing = new Map();

function readDraft(key = draftKey()) {
  if (temporaryDrafts.has(key)) return temporaryDrafts.get(key);
  const raw = saved.get(key + '.v2');
  if (raw) {
    try {
      const { text, reply } = JSON.parse(raw);
      if (typeof text === 'string' && Number.isSafeInteger(reply) && reply >= 0) return { text, reply };
    } catch {}
  }
  // Old drafts were plain text. A separate key keeps literal JSON messages intact.
  return { text: saved.get(key), reply: 0 };
}

function writeDraft(key, text, reply) {
  const draft = { text, reply };
  const stored = saved.set(key + '.v2', text || reply ? JSON.stringify(draft) : null);
  if (stored) {
    saved.set(key, null);
    temporaryDrafts.delete(key);
  } else temporaryDrafts.set(key, draft);
}

function rememberDraft() {
  const field = $('.composer textarea');
  if (editingMessage(field?.form)) return;
  if (field && field.form.dataset.room === draftKey()) writeDraft(draftKey(), field.value, S.reply?.id || 0);
}

function forgetDrafts(user, sid) {
  const prefix = 'draft.' + user + '.' + (sid ? sid + '.' : '');
  for (const map of [temporaryDrafts, outgoing])
    for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('corona:' + prefix)) localStorage.removeItem(key);
  } catch {}
}
function hasDrafts(user) {
  const prefix = 'draft.' + user + '.';
  for (const [key, draft] of temporaryDrafts)
    if (key.startsWith(prefix) && (draft.text || draft.reply)) return true;
  try {
    return Object.keys(localStorage).some(
      (key) => key.startsWith('corona:' + prefix) && localStorage.getItem(key)
    );
  } catch {
    return false;
  }
}

function updateSendButton() {
  const form = $('.composer');
  if (!form) return;
  if (updateEditButton(form)) {
    form.removeAttribute('data-mic');
    return;
  }
  renderOutbox(form);
  const blocked =
    pendingNavigation?.panel ||
    form.dataset.busy ||
    S.reply?.state ||
    S.space.paused ||
    form.dataset.room !== draftKey();
  const text = form.elements.text.value.trim();
  $('.send-btn', form).disabled = !!blocked || !text || alreadySending(form, text);
  form.toggleAttribute(
    'data-mic',
    !blocked && !form.elements.text.value && !(S.reply && form.hasAttribute('data-sending'))
  );
}

function showReply() {
  const m = S.reply;
  const bar = $('#reply-bar');
  if (!bar) return;
  const log = $('#log');
  const reading = log && readingPosition(log);
  let label = '';
  if (m?.state === 'checking')
    label = '<span role="status">' + tr('Checking the original message…') + '</span>';
  else if (m?.state === 'failed')
    label =
      '<span role="alert">' +
      tr('Couldn’t load the original message.') +
      '</span>' +
      button('retry-reply', tr('Retry'), '', 'bare');
  else if (m?.state === 'missing')
    label =
      '<span role="alert">' +
      tr('Original message deleted') +
      '<small>' +
      tr('Cancel the reply to send your text.') +
      '</small></span>';
  else if (m)
    label =
      '<span class="reply-preview"><b class="trim">' +
      tr('Replying to') +
      ' ' +
      esc(m.name) +
      '</b><span>' +
      esc(maxText(m.text || tr('Attachment'), 130)) +
      '</span></span>';
  bar.innerHTML = m ? icon('reply', 17) + label + tool('cancel-reply', tr('Cancel reply'), 'close') : '';
  updateSendButton();
  if (reading) restoreReading(log, reading);
}

function setReply(message) {
  if (message) releaseDeliveryDraft($('.composer'));
  S.reply = message;
  rememberDraft();
  showReply();
  if (message && !message.state) bounceMessagePart($('#reply-bar .reply-preview'));
}

async function checkReply() {
  const id = S.reply?.id;
  if (!id || S.app !== 'chat') return;
  const pending = { id, state: 'checking' };
  S.reply = pending;
  showReply();
  try {
    // Older quotes can fall outside both the current page and a search result.
    const { messages } = await api(chatPath() + '/messages?after=' + (id - 1) + '&before=' + (id + 1));
    if (S.reply !== pending) return;
    S.reply = messages.find((row) => row.id === id) || { id, state: 'missing' };
  } catch {
    if (S.reply !== pending) return;
    S.reply = { id, state: 'failed' };
  }
  showReply();
}

function reconcileReply() {
  if (!S.reply) return;
  const original = S.messages.find((row) => row.id === S.reply.id);
  if (original) {
    if (!S.reply.state && original.name === S.reply.name && original.text === S.reply.text) return;
    S.reply = original;
  } else if (S.query || (S.more && S.reply.id < S.messages[0]?.id)) {
    if (S.reply.state !== 'missing') checkReply();
    return;
  } else S.reply = { id: S.reply.id, state: 'missing' };
  showReply();
}
