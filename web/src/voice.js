'use strict';

function voiceRow(file, post) {
  return `<div class="voice-note" data-voice="${file.id}">
    ${recordingPlayer(file, false, post)}
    <div class="voice-output" hidden></div>
  </div>`;
}

const speechReader = new SpeechSession();
let activeSpeech;
let voiceResults = new WeakMap();

// A watch event can insert the message before or after its upload response.
// Keep only recent envelopes in this conversation, never the WAV or its URL.
const sentVoicePeaks = new Map();
function showSentVoicePeaks(log) {
  for (const [id, { peaks, duration }] of sentVoicePeaks) {
    const player = $(`[data-voice="${id}"] .recording-player`, log);
    if (player && !recordingPeaks.has(player)) drawRecordingPeaks(player, peaks, duration);
  }
}
function rememberVoicePeaks(id, recording) {
  sentVoicePeaks.set(id, recording);
  if (sentVoicePeaks.size > 8) sentVoicePeaks.delete(sentVoicePeaks.keys().next().value);
  showSentVoicePeaks($('#log'));
}

function watchVoiceNotes(log, signal) {
  showRecordingHints(log);
  const observer = new MutationObserver((changes) => {
    if (sentVoicePeaks.size) showSentVoicePeaks(log);
    for (const change of changes)
      for (const node of change.addedNodes)
        if (node.nodeType === Node.ELEMENT_NODE && node.isConnected) showRecordingHints(node);
    if (playingVoice?.note && !playingVoice.note.isConnected) stopVoicePlayback();
    if (activeSpeech && !activeSpeech.note.isConnected) cancelSpeech();
  });
  observer.observe(log, { childList: true, subtree: true });
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      stopVoiceNotes();
    },
    { once: true }
  );
}

function stopVoiceNotes() {
  sentVoicePeaks.clear();
  stopVoicePlayback();
  cancelSpeech();
  voiceResults = new WeakMap();
}
function cancelSpeech() {
  const note = activeSpeech?.note;
  activeSpeech?.controller.abort();
  activeSpeech = null;
  speechReader.close();
  if (note?.isConnected) hideVoiceText(note);
}

function speechProblem(code) {
  const messages = {
    unsupported: tr('This device cannot run offline transcription.'),
    network: tr('Speech pack unavailable. Check your connection.'),
    checksum: tr('The speech pack failed verification.'),
    storage: tr('Couldn’t save the pack. Check free space on this device.'),
    silent: tr('No speech detected.'),
    'no-audio': tr('No audio track in this video.'),
    format: tr('This audio format cannot be decoded.'),
    long: tr('Choose a recording up to 10 minutes long.'),
    file: tr('Couldn’t load the recording.'),
  };
  return messages[code] || tr('Couldn’t transcribe this recording.');
}
// Lay out one selectable copy before revealing it. The first fourteen
// words have separate beats. Longer passages share the remaining time.
function transcriptText(text) {
  const block = document.createElement('p');
  block.className = 'transcript-body';
  block.dir = 'auto';
  const animate = sheetMotion.moves();
  const count = animate ? text.match(/\S+/gu)?.length || 0 : 0;
  const beat = Math.min(88, 510 / Math.max(1, Math.min(13, count - 1)));
  const group = Math.max(1, Math.ceil((count - 14) / 52));
  const delay = (i) =>
    Math.round(
      54 + Math.min(i, 13) * beat + Math.max(0, i - 13) * Math.min(29, 550 / Math.max(1, count - 13))
    );
  let start = 0,
    word = 0;
  function paragraph(end) {
    const line = document.createElement('span');
    line.className = 'transcript-paragraph';
    const value = text.slice(start, end);
    if (!animate) line.textContent = value;
    else {
      let offset = 0,
        from = word;
      const emit = (until) => {
        const run = document.createElement('span');
        run.className = 'transcript-word';
        run.style.setProperty('--at', delay(from) + 'ms');
        run.textContent = value.slice(offset, until);
        line.append(run);
        offset = until;
        from = word;
      };
      for (const token of value.matchAll(/\S+\s*/gu)) {
        word++;
        if (word <= 14 || word - from >= group) emit(token.index + token[0].length);
      }
      if (offset < value.length) emit(value.length);
    }
    block.append(line);
    start = end;
  }
  for (const stop of text.matchAll(/[.!?…][»”"]? +(?=\p{Lu})/gu)) {
    const end = stop.index + stop[0].length;
    if (end - start >= 140 && text.length - end > 65) paragraph(end);
  }
  paragraph(text.length);
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'transcript-copy';
  action.setAttribute('aria-label', tr('Copy transcript'));
  action.innerHTML = icon('copy', 17) + esc(tr('Copy'));
  if (animate) action.style.setProperty('--at', delay(count) + 'ms');
  action.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      if (action.isConnected) copiedAt(action);
    } catch {
      if (!block.isConnected) return;
      const range = document.createRange();
      range.selectNodeContents(block);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      announce(tr('Select and copy'));
    }
  };
  const content = document.createDocumentFragment();
  content.append(block, action);
  return content;
}

const transcriptRuns = new WeakMap();
function transcriptAction(control, label, cancel = false) {
  const pending = control.hasAttribute('aria-busy');
  control.title = label;
  control.setAttribute('aria-label', label);
  if (pending === cancel) return;
  if (cancel) control.setAttribute('aria-busy', 'true');
  else control.removeAttribute('aria-busy');
  control.innerHTML = icon(cancel ? 'close' : 'transcript', 24);
}

function voicePanel(note, content, label) {
  const out = $('.voice-output', note),
    control = $('.voice-text', note);
  const expanded = !!content,
    log = note.closest('#log');
  const video = note.classList.contains('video-note');
  const origin = video && log && note.getBoundingClientRect();
  const animate = !video && sheetMotion.moves() && log && note.isConnected;
  const anchor = log && readingPosition(log);
  const bounds = expanded && log && !anchor ? log.getBoundingClientRect() : null;
  const wasVisible = bounds && control.getBoundingClientRect().bottom > bounds.top;
  const prior = out.getBoundingClientRect().height;
  const opacity = out.hidden ? 0 : Number(getComputedStyle(out).opacity);
  transcriptRuns.get(note)?.cancel();
  transcriptRuns.delete(note);
  control.setAttribute('aria-expanded', String(expanded));
  transcriptAction(control, label);
  out.inert = !expanded;
  if (expanded) {
    out.hidden = false;
    if (typeof content === 'string') out.innerHTML = content;
    else out.replaceChildren(content);
  }
  const next = expanded ? out.getBoundingClientRect().height : 0;
  const finish = () => {
    transcriptRuns.delete(note);
    if (!expanded) {
      out.hidden = true;
      out.replaceChildren();
    }
  };
  if (animate && prior !== next && !anchor && Math.max(prior, next) < log.clientHeight) {
    const run = out.animate(
      [
        { height: prior + 'px', opacity },
        { height: next + 'px', opacity: expanded ? 1 : 0 },
      ],
      {
        duration: expanded ? 202 : 135,
        easing: expanded ? 'cubic-bezier(.19,.87,.27,1)' : 'cubic-bezier(.25,.55,.44,1)',
      }
    );
    transcriptRuns.set(note, run);
    run.onfinish = () => {
      if (transcriptRuns.get(note) === run) finish();
    };
  } else finish();
  if (video && log) {
    // Keep the frame still where possible. At the bottom of the reversed
    // timeline leave room for the first lines above the composer.
    const viewport = log.getBoundingClientRect();
    const rect = note.getBoundingClientRect();
    if (origin.bottom > viewport.top && origin.top < viewport.bottom) {
      const top = expanded
        ? Math.max(viewport.top + 8, Math.min(origin.top, viewport.bottom - rect.height - 8))
        : origin.top;
      log.scrollTop += rect.top - top;
    } else if (anchor) restoreReading(log, anchor);
  } else if (anchor) restoreReading(log, anchor);
  else if (wasVisible && note.offsetHeight > bounds.height) {
    // At the bottom of the reversed log, a tall message grows upwards.
    // Keep its play button and first line in view, not the last paragraph.
    log.scrollTop += note.getBoundingClientRect().top - bounds.top - 8;
  }
}

function hideVoiceText(note) {
  voicePanel(note, null, tr('Transcribe'));
}
function showVoiceText(note, markup) {
  voicePanel(note, markup, tr('Hide transcript'));
}
function displayTranscript(note, result) {
  showVoiceText(note, transcriptText(result.text));
  announce(tr('Done'));
}
function noteForMenu(post) {
  return $('#log [data-msg="' + post + '"] :is(.voice-note, .video-note)');
}
function voiceMenu(message) {
  const file = S.files.find((item) => item.id === message.file);
  if (!file || (!isVoiceFile(file) && !attachmentVideoType(file))) return '';
  const shown = voiceResults.has(noteForMenu(message.id));
  const options = shown
    ? button('voice-copy', tr('Copy transcript'), 'copy', 'bare', message.id) +
      button('voice-options', tr('Transcript language'), 'globe', 'bare', message.id)
    : '';
  return (
    options +
    (isVoiceFile(file) ? '' : button('file', tr('Open file'), 'video', 'bare', file.id)) +
    recordingActions(file)
  );
}
function speechOptions(post) {
  const note = noteForMenu(post);
  if (!note || !voiceResults.has(note)) return;
  const id = Number(note.dataset.voice || note.dataset.video);
  const row = voiceResults.get(note);
  show(
    tr('Transcript language'),
    '<div class="picker">' +
      [
        ['auto', tr('Automatic')],
        ['ru', 'Русский'],
        ['en', 'English'],
        ['uk', 'Українська'],
      ]
        .map(
          ([key, title]) =>
            `<button type="button" data-language="${key}" aria-pressed="${key === row.hint}">${title}${key === row.hint ? icon('check') : ''}</button>`
        )
        .join('') +
      '</div>',
    'voice-settings'
  );
  for (const item of $$('[data-language]', modal))
    item.onclick = () => {
      closeModal();
      if (note.isConnected && item.dataset.language !== row.hint)
        readTranscript(note, id, item.dataset.language);
    };
}

async function readTranscript(note, id, language = 'auto') {
  if (activeSpeech) cancelSpeech();
  const movie = attachmentVideos.get(note);
  const file = movie?.file || S.files.find((item) => item.id === id);
  if (!S.user || !note.isConnected || !file || (!movie && !isVoiceFile(file))) return;
  const request = { note, key: draftKey(), dialog: dialogRevision, controller: new AbortController() };
  activeSpeech = request;
  const current = () =>
    activeSpeech === request &&
    note.isConnected &&
    S.user &&
    draftKey() === request.key &&
    (movie ? movie.current() : S.files.some((item) => item.id === id));
  const control = $('.voice-text', note);
  // A missing model routes straight into Settings. Avoid flashing a spinner
  // in the chat during the short local cache check.
  const waiting = setTimeout(() => {
    if (!current()) return;
    transcriptAction(control, tr('Cancel'), true);
  }, 180);
  let result;
  try {
    if (movie) await movie.checkAudio(request.controller.signal);
    if (!current()) return;
    result = await speechReader.run({
      language,
      onSamples: movie
        ? undefined
        : (pcm) => {
            if (current()) setRecordingPeaks($('.recording-player', note), pcm);
          },
      read: async (signal) => {
        if (!current()) throw new DOMException('Cancelled', 'AbortError');
        return movie ? movie.sample(signal) : readMediaBlob(file, signal);
      },
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      if (activeSpeech === request) cancelSpeech();
      return;
    }
    result = { code: error.code || 'engine' };
  } finally {
    clearTimeout(waiting);
    if (activeSpeech === request && !current()) cancelSpeech();
  }
  if (!current()) return;
  activeSpeech = null;
  if (result.type === 'result') {
    voiceResults.set(note, { ...result, hint: language });
    displayTranscript(note, result);
  } else if (result.code === 'setup') {
    hideVoiceText(note);
    if (
      request.dialog === dialogRevision &&
      !document.hidden &&
      !pendingNavigation &&
      !liveWindow?.open &&
      (!modal.open || modal.contains(note))
    ) {
      if (movie) movie.setup(language);
      else speechSettings(id, control);
    }
  } else {
    showVoiceText(
      note,
      '<p role="status">' +
        speechProblem(result.code) +
        '</p>' +
        (['silent', 'no-audio', 'long', 'format', 'unsupported'].includes(result.code)
          ? ''
          : button('voice-retry', tr('Retry'), 'retry', 'bare', id))
    );
  }
}

const voiceActions = {
  'voice-play': toggleVoice,
  'recording-options': (_, trigger) => recordingOptions(trigger),
  'voice-text': (id, button) => {
    const note = button.closest('.voice-note,.video-note');
    if (!note) return;
    if (activeSpeech?.note === note) return cancelSpeech();
    if (button.getAttribute('aria-expanded') === 'true') return hideVoiceText(note);
    if (voiceResults.has(note)) return displayTranscript(note, voiceResults.get(note));
    readTranscript(note, id);
  },
  'speech-settings': speechSettings,
  'voice-retry': (id, button) => readTranscript(button.closest('.voice-note,.video-note'), id),
  'voice-copy': (post, button) => {
    const result = voiceResults.get(noteForMenu(post));
    if (result) return copy(result.text, button);
  },
  'voice-options': speechOptions,
};
