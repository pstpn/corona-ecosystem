'use strict';

// One transport for recordings in chat, Drive and the unsent attachment
// preview. Opening a chat alone must not request every recording.
let playingVoice;
const recordingPeaks = new WeakMap();
const recordingPreviews = new WeakMap();
const uploadRecordings = new WeakMap();
const measuredPlayers = new WeakSet();

function isVoiceFile(file) {
  const type = (file.mime || file.type || '').split(';', 1)[0].trim().toLowerCase();
  if (type.startsWith('image/') || /\.(?:mp4|mov)$/i.test(file.name)) return false;
  // Some providers report the container for these two audio-only formats.
  if (type.startsWith('video/'))
    return (
      (type === 'video/mp4' && /\.m4a$/i.test(file.name)) ||
      (type === 'video/webm' && /\.weba$/i.test(file.name))
    );
  return type.startsWith('audio/') || /\.(?:mp3|wav|m4a|aac|ogg|oga|opus|weba|flac|aiff?)$/i.test(file.name);
}
function recordingTitle(file) {
  const name = file.name?.trim() || tr('Voice');
  return name.replace(/\.(?:mp3|wav|m4a|aac|ogg|oga|opus|weba|flac|aiff?)$/i, '') || name;
}
function voiceTime(seconds, total = false) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (total && seconds > 0) seconds = Math.max(1, Math.round(seconds));
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

function validDurationMs(value) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647;
}

// Use the envelope already captured by the recorder or a visible attachment
// preview. Sending never waits for a decode and never reads the file again.
function recordingHeaders(recording) {
  if (!(recording?.duration > 0)) return;
  const ms = Math.max(1, Math.round(recording.duration * 1000));
  if (!validDurationMs(ms)) return;
  const headers = { 'X-Corona-Audio-Duration-Ms': String(ms) };
  if (recording.peaks?.length) {
    const bins = Float32Array.from({ length: 64 }, (_, i) => recordingLevel(recording.peaks, i, 64));
    const max = Math.max(...bins);
    if (Number.isFinite(max)) {
      const levels = Uint8Array.from(bins, (level) => Math.round((255 * level) / (max || 1)));
      headers['X-Corona-Audio-Waveform'] = btoa(String.fromCharCode(...levels));
    }
  }
  return headers;
}

// A 64-byte envelope ends with two padding characters and four unused bits.
// Only this canonical encoding can enter the markup. Neither hint enables
// playback or sets the seek range, which depend on the native audio element.
function recordingHint(file) {
  const wave = file.waveform;
  return typeof wave === 'string' && wave.length === 88 && /^[A-Za-z0-9+/]{85}[AQgw]==$/.test(wave)
    ? ` data-waveform="${wave}"`
    : '';
}

function showRecordingHints(root) {
  for (const player of $$('.recording-player[data-waveform]', root)) {
    const wave = player.dataset.waveform;
    delete player.dataset.waveform;
    if (!recordingPeaks.has(player))
      drawRecordingPeaks(
        player,
        Float32Array.from(atob(wave), (ch) => ch.charCodeAt(0) / 255)
      );
  }
}

function reflectPlayback(button, audio, event) {
  const surface = button.closest('.recording-player') || button;
  const active = !!audio && !audio.error && !audio.paused && !audio.ended;
  const running = surface.hasAttribute('data-playing');
  // A pending play can already be paused. Breathe only on confirmed
  // playback, and ignore repeated playing events after a seek.
  const confirmed = active && (running || event?.type === 'playing');
  if (active && !confirmed) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
  setPlaybackGlyph(surface, confirmed, sheetMotion.moves());
  return active;
}

function reflectRecording(button, audio, event) {
  const active = reflectPlayback(button, audio, event);
  const label = active ? tr('Pause recording') : tr('Play recording');
  if (button.title === label) return;
  button.title = label;
  button.setAttribute('aria-label', button.dataset.clip + ' · ' + label);
}

function recordingPlayer(file, preview = false, post, voice = !preview && file.voice === true) {
  const name = esc(voice ? tr('Voice message') : file.name?.trim() || tr('Voice'));
  const options = tr('Voice message options');
  const title =
    !voice && file.name?.trim()
      ? `<bdi class="voice-name trim" title="${name}">${esc(recordingTitle(file))}</bdi>`
      : '';
  const play = `<button class="voice-play" type="button" data-action="voice-play" data-id="${file.id || 0}" data-clip="${name}" aria-label="${name} · ${tr('Play recording')}" title="${tr('Play recording')}">
      ${playbackDisc('voice-disc')}
    </button>`;
  const timed = validDurationMs(file.durationMs);
  const label = timed ? voiceTime(file.durationMs / 1000, true) : esc(bytes(file.size));
  const time = `<button class="voice-time${label.length > 5 ? ' long-time' : ''}" type="button" data-action="${post ? 'message-options' : 'recording-options'}" data-id="${post || file.id || 0}" aria-haspopup="dialog" aria-expanded="false" aria-label="${options} · ${name} · ${label}" title="${options}">${label}</button>`;
  const seek = `<div class="voice-seek">
      <div class="voice-line"><small aria-hidden="true"></small></div>
      <input type="range" min="0" max="1" value="0" step="0.05" disabled aria-label="${tr('Recording position')} · ${name}">
    </div>`;
  const transcript = preview ? '' : tool('voice-text', tr('Transcribe'), 'transcript', file.id, 'voice-text');
  // Keep the keyboard sequence in the same order as the visible controls.
  return `<div class="recording-player${preview ? ' player-preview' : ''}${title ? ' audio-file' : ''}"${timed ? recordingHint(file) : ''}>
    ${title ? title + time + transcript + play + seek : play + time + seek + transcript}
  </div>`;
}

function setRecordingDuration(player, seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const time = $('.voice-time', player);
  const duration = voiceTime(seconds, true);
  if (time.textContent === duration) return;
  time.textContent = duration;
  time.classList.toggle('long-time', duration.length > 5);
  time.setAttribute(
    'aria-label',
    time.title + ' · ' + $('.voice-play', player).dataset.clip + ' · ' + duration
  );
}

// Retain only a normalized envelope. The speech worker can take ownership
// of the original PCM buffer as soon as this measurement finishes.
function recordingEnvelope(pcm) {
  const count = Math.min(4096, Math.max(384, Math.ceil(pcm.length / 512)));
  const peaks = new Float32Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const start = Math.round((i * pcm.length) / count);
    const end = Math.round(((i + 1) * pcm.length) / count);
    let sum = 0;
    for (let j = start; j < end; j++) sum += pcm[j] * pcm[j];
    peaks[i] = (sum / Math.max(1, end - start)) ** 0.35;
    peak = Math.max(peak, peaks[i]);
  }
  if (peak) for (let i = 0; i < count; i++) peaks[i] /= peak;
  return peaks;
}

function recordingLevel(peaks, i, count) {
  const start = Math.floor((i * peaks.length) / count);
  const end = Math.ceil(((i + 1) * peaks.length) / count);
  let sum = 0,
    peak = 0;
  for (let j = start; j < end; j++) {
    sum += peaks[j];
    peak = Math.max(peak, peaks[j]);
  }
  return (0.42 * sum) / (end - start) + 0.58 * peak;
}

function recordingBars(peaks, width, height) {
  const count = Math.max(1, Math.floor(width / 6.4));
  const step = width / count;
  const size = Math.min(step, Math.max(3, step - 2.1));
  let bars = '';
  for (let i = 0; i < count; i++) {
    const value = recordingLevel(peaks, i, count);
    const h = Math.max(4, value ** 1.17 * height * 0.86);
    bars += `<rect x="${(i * step + (step - size) / 2).toFixed(2)}" y="${((height - h) / 2).toFixed(2)}" width="${size.toFixed(2)}" height="${h.toFixed(2)}" rx="${(size / 2).toFixed(2)}"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" fill="white">${bars}</svg>`;
  return 'url(data:image/svg+xml;base64,' + btoa(svg) + ')';
}

function setRecordingPeaks(player, pcm, upload) {
  if (!player.isConnected || !pcm.length || recordingPeaks.has(player)) return;
  const recording = { peaks: recordingEnvelope(pcm), duration: pcm.length / 16000 };
  if (upload) uploadRecordings.set(upload, recording);
  drawRecordingPeaks(player, recording.peaks, recording.duration);
}

function drawRecordingPeaks(player, peaks, duration) {
  const track = $('.voice-line', player);
  if (!player.hasAttribute('data-active')) setRecordingDuration(player, duration);
  let width, height;
  const observer = new ResizeObserver(([entry]) => {
    if (!player.isConnected) return observer.disconnect();
    const next = entry.contentRect;
    if (!next.width || !next.height || (width === next.width && height === next.height)) return;
    width = next.width;
    height = next.height;
    track.style.setProperty('--envelope', recordingBars(peaks, width, height));
    track.classList.add('sampled');
  });
  recordingPeaks.set(player, observer);
  observer.observe(track);
}

// Probe local files during review, and remote files only after playback
// starts. Never allocate decoded audio using a duration supplied by a peer.
async function measureRecording(player, file, owner, duration) {
  if (!file?.size || recordingPeaks.has(player) || measuredPlayers.has(player)) return;
  measuredPlayers.add(player);
  const local = file instanceof Blob;
  const cached = uploadRecordings.get(file);
  if (cached?.peaks) return drawRecordingPeaks(player, cached.peaks, cached.duration);
  if (cached) return setRecordingDuration(player, cached.duration);
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 5000);
  owner.addEventListener('abort', cancel, { once: true });
  try {
    if (local) {
      duration = await recordingDuration(file, signal);
      if (signal.aborted || !player.isConnected || !Number.isFinite(duration) || duration <= 0) return;
      if (!player.hasAttribute('data-active')) setRecordingDuration(player, duration);
      uploadRecordings.set(file, { duration });
    }
    if (file.size > 4 * 1024 * 1024 || !Number.isFinite(duration) || duration <= 0 || duration > 120) return;
    const source = local ? file : await readMediaBlob(file, signal);
    if (signal.aborted || !player.isConnected) return;
    const pcm = await decodeSpeech(source, signal, duration);
    if (!signal.aborted) setRecordingPeaks(player, pcm, local && file);
  } catch {
    // Metadata or waveform failure should not prevent native playback.
  } finally {
    clearTimeout(timer);
    owner.removeEventListener('abort', cancel);
  }
}

function restRecording(player) {
  const slider = $('input', player);
  slider.disabled = true;
  slider.value = '0';
  slider.removeAttribute('aria-valuetext');
  $('.voice-line', player).style.removeProperty('--played');
  player.removeAttribute('data-active');
}

function stopVoicePlayback() {
  if (!playingVoice) return;
  const { player, audio, button, events } = playingVoice;
  playingVoice = null;
  events.abort();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  restRecording(player);
  reflectRecording(button);
}

// Keep the native range for keys and assistive technology. A pointer
// previews a position without seeking the media until the gesture commits.
function bindRecordingSeek(slider, audio, paint, options) {
  const track = slider.parentElement;
  let drag;
  const seek = (seconds) => {
    if (Number.isFinite(audio.duration)) audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
  };
  function finish(commit) {
    const { id, position } = drag;
    drag = null;
    track.removeAttribute('data-scrubbing');
    track.removeAttribute('data-precise');
    if (slider.hasPointerCapture(id)) slider.releasePointerCapture(id);
    if (commit) seek(position * audio.duration);
    if (!options.signal.aborted) paint();
  }
  function cancel(event) {
    if (drag && (event.pointerId == null || event.pointerId === drag.id)) finish(false);
  }
  function move(event) {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = Math.abs(event.clientY - drag.y);
    const fine = dy > 24;
    const commit = event.type === 'pointerup';
    if (drag.position == null) {
      if (dy > 7 && dy > Math.abs(dx)) return finish(false);
      if (!commit && (Math.abs(dx) < 3 || Math.abs(dx) < dy)) return;
      drag.position = (event.clientX - drag.left) / drag.width;
      track.setAttribute('data-scrubbing', '');
    } else if (fine === drag.fine) {
      drag.position += (dx / drag.width) * (fine ? 0.2 : 1);
    }
    // Rebase at every visible position, including changes of precision
    // and both limits, so the first pixel back always moves the marker.
    drag.position = Math.max(0, Math.min(1, drag.position));
    if (fine !== drag.fine) track.toggleAttribute('data-precise', fine);
    drag.fine = fine;
    drag.x = event.clientX;
    if (commit) finish(true);
    else paint();
  }
  slider.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || slider.disabled) return;
      event.preventDefault();
      if (!event.isPrimary || drag) return;
      const { left, width } = slider.getBoundingClientRect();
      if (!width) return;
      try {
        slider.setPointerCapture(event.pointerId);
      } catch {
        return;
      }
      if (event.pointerType === 'mouse') slider.focus({ preventScroll: true });
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, width };
    },
    options
  );
  for (const name of ['pointermove', 'pointerup']) slider.addEventListener(name, move, options);
  for (const name of ['pointercancel', 'lostpointercapture', 'keydown'])
    slider.addEventListener(name, cancel, options);
  window.addEventListener('blur', cancel, options);
  document.addEventListener('visibilitychange', cancel, options);
  options.signal.addEventListener('abort', cancel, { once: true });
  slider.addEventListener(
    'input',
    () => {
      if (!drag) seek(Number(slider.value));
      paint();
    },
    options
  );
  return () => (drag?.position == null ? audio.currentTime : drag.position * audio.duration);
}

function toggleVoice(id, button) {
  const player = button.closest('.recording-player');
  const preview = recordingPreviews.get(player);
  const file = preview?.file || S.files.find((item) => item.id === id);
  if (!player?.isConnected || !file || !isVoiceFile(file)) return;
  pauseAttachmentVideo();
  if (playingVoice?.player === player) {
    const { audio, resume } = playingVoice;
    if (audio.paused || audio.ended) resume();
    else {
      audio.pause();
      reflectRecording(button, audio);
    }
    return;
  }
  stopVoicePlayback();
  const audio = new Audio();
  const events = new AbortController();
  const options = { signal: events.signal };
  const slider = $('input', player),
    track = $('.voice-line', player),
    time = $('.voice-seek small', player);
  let frame = 0;
  const fail = () => {
    if (playingVoice?.audio !== audio) return;
    stopVoicePlayback();
    notify(tr('Couldn’t load the recording.'));
  };
  const paint = () => {
    const duration = audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const position = readPosition();
    if (slider.disabled || Number(slider.max) !== duration) {
      slider.max = String(duration);
      slider.disabled = false;
      setRecordingDuration(player, duration);
      player.setAttribute('data-active', '');
    }
    track.style.setProperty('--played', (100 * position) / duration + '%');
    slider.value = String(position);
    const label = voiceTime(position) + ' / ' + voiceTime(duration, true);
    if (slider.getAttribute('aria-valuetext') !== label) slider.setAttribute('aria-valuetext', label);
    if (document.activeElement === slider || track.parentElement.hasAttribute('data-scrubbing')) {
      const cursor =
        duration > 8 ? voiceTime(position) : position.toFixed(1).replace('.', lang === 'ru' ? ',' : '.');
      if (time.textContent !== cursor) time.textContent = cursor;
    }
  };
  const tick = () => {
    frame = 0;
    paint();
    if (!reducedChatMotion.matches && !audio.paused && !audio.ended && !document.hidden)
      frame = requestAnimationFrame(tick);
  };
  const update = (event) => {
    reflectRecording(button, audio, event);
    if (frame) cancelAnimationFrame(frame);
    tick();
  };
  const resume = () => {
    if (audio.ended) audio.currentTime = 0;
    audio.play().catch((error) => {
      if (error.name !== 'AbortError') fail();
    });
  };
  playingVoice = { player, note: player.closest('.voice-note'), audio, button, events, resume };
  events.signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  for (const name of ['loadedmetadata', 'timeupdate', 'durationchange'])
    audio.addEventListener(name, paint, options);
  for (const name of ['play', 'playing', 'pause']) audio.addEventListener(name, update, options);
  if (!preview?.local)
    audio.addEventListener('playing', () => measureRecording(player, file, events.signal, audio.duration), {
      ...options,
      once: true,
    });
  audio.addEventListener('ended', stopVoicePlayback, options);
  audio.addEventListener('error', fail, options);
  document.addEventListener('visibilitychange', update, options);
  document.addEventListener('corona-call-audio', stopVoicePlayback, options);
  const readPosition = bindRecordingSeek(slider, audio, paint, options);
  slider.addEventListener('focus', paint, options);
  // Start directly within the original gesture for Safari.
  audio.src = preview?.source || fileURL(id, true);
  resume();
}

function mountRecordingPreview(host, file, local = false, recording) {
  stopVoicePlayback();
  host.innerHTML = recordingPlayer(file, true, null, !!recording);
  const player = $('.recording-player', host);
  const handle = { file, local, source: local ? URL.createObjectURL(file) : fileURL(file.id, true) };
  const controller = new AbortController();
  recordingPreviews.set(player, handle);
  if (recording) drawRecordingPeaks(player, recording.peaks, recording.duration);
  else if (local) measureRecording(player, file, controller.signal);
  else showRecordingHints(host);
  return () => {
    controller.abort();
    recordingPeaks.get(player)?.disconnect();
    if (playingVoice?.player === player) stopVoicePlayback();
    if (handle.source.startsWith('blob:')) URL.revokeObjectURL(handle.source);
    recordingPreviews.delete(player);
  };
}

function recordingActions(file) {
  return (
    `<a class="btn bare" href="${fileURL(file.id)}" download="${esc(file.name)}">${icon('download', 18)}${tr('Download')}</a>` +
    button('file-link', tr('Copy link'), 'link', 'bare', file.id)
  );
}

function recordingDetail(file) {
  show(tr('Audio'), '<div class="recording-stage"></div>', 'recording-dialog');
  disposeDialog = mountRecordingPreview($('.recording-stage', modal), file);
}

// A small native dialog keeps Escape, focus and outside taps local even
// when the recording is already inside an attachment or Drive dialog.
function recordingOptions(trigger) {
  const player = trigger.closest('.recording-player');
  const preview = recordingPreviews.get(player);
  const note = player.closest('.voice-note');
  const post = Number(note?.closest('[data-msg]')?.dataset.msg);
  const id = Number($('.voice-play', player).dataset.id);
  const space = S.sid;
  const member = S.user?.id;
  const file = preview?.local ? preview.file : S.files.find((item) => item.id === id);
  const current = () =>
    trigger.isConnected &&
    !trigger.closest('[inert]') &&
    S.sid === space &&
    member &&
    S.user?.id === member &&
    !pendingNavigation &&
    !liveWindow?.open &&
    (!preview || recordingPreviews.get(player) === preview) &&
    (preview?.local || S.files.some((item) => item.id === id)) &&
    (!post || messageForAction(post)?.file === id);
  if (!file || !current() || !isVoiceFile(file) || trigger.getAttribute('aria-expanded') === 'true') return;
  const panel = document.createElement('dialog');
  panel.className = 'recording-actions';
  panel.setAttribute('aria-label', tr('Voice message options'));
  const name = esc(file.name?.trim() || tr('Voice'));
  const link = preview?.local ? preview.source : fileURL(id);
  const text = voiceResults.get(note);
  const transcript =
    note && (text || (!activeSpeech && $('.voice-text', note).getAttribute('aria-expanded') !== 'true'));
  panel.innerHTML = `<div class="recording-info">
    <div><bdi class="trim" title="${name}">${name}</bdi><small>${bytes(file.size)}</small></div>
    <button type="button" aria-label="${tr('Close')}" data-dismiss>${icon('close', 18)}</button>
    </div><div class="recording-tools">
    ${transcript ? `<button type="button" data-transcript>${icon(text ? 'copy' : 'transcript', 18)}${text ? tr('Copy transcript') : tr('Transcribe')}</button>` : ''}
    <a href="${esc(link)}" download="${name}">${icon('download', 18)}${tr('Save')}</a>
    ${post ? `<button type="button" data-more>${icon('chat', 18)}${tr('Message actions')}</button>` : ''}
    ${preview && !preview.local ? button('file-link', tr('Copy link'), 'link', 'bare', id) : ''}
    ${preview && !preview.local && allows(file) ? button('delete-file', tr('Delete file'), 'trash', 'bare red', id) : ''}
    </div>`;
  const events = new AbortController();
  const observer = new MutationObserver(() => {
    if (!current()) dismiss();
  });
  function dismiss() {
    if (events.signal.aborted) return;
    events.abort();
    observer.disconnect();
    trigger.setAttribute('aria-expanded', 'false');
    panel.close();
    panel.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }
  panel.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  panel.onclick = (event) => {
    const item = event.target.closest('button,a');
    if (!item) {
      const box = panel.getBoundingClientRect();
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        dismiss();
      return;
    }
    if (!current() || (item.dataset.action === 'delete-file' && !allows(file))) {
      event.preventDefault();
      event.stopPropagation();
      return dismiss();
    }
    if (item.hasAttribute('download')) {
      requestAnimationFrame(dismiss);
      return;
    }
    dismiss();
    if (item.hasAttribute('data-more')) options(post, trigger);
    if (item.hasAttribute('data-transcript')) {
      if (text) copy(text.text);
      else $('.voice-text', note).click();
    }
  };
  const handlers = { signal: events.signal };
  window.addEventListener('resize', dismiss, handlers);
  document.addEventListener('visibilitychange', dismiss, handlers);
  document.addEventListener('corona-call-audio', dismiss, handlers);
  document.body.append(panel);
  trigger.setAttribute('aria-expanded', 'true');
  observer.observe(document.body, { childList: true, subtree: true });
  const view = window.visualViewport;
  const left = (view?.offsetLeft || 0) + 8;
  const top = (view?.offsetTop || 0) + 8;
  const width = (view?.width || document.documentElement.clientWidth) - 16;
  const height = (view?.height || document.documentElement.clientHeight) - 16;
  panel.style.maxWidth = width + 'px';
  panel.style.maxHeight = height + 'px';
  panel.showModal();
  const rect = trigger.getBoundingClientRect();
  const x = Math.max(left, Math.min(rect.left - 10, left + width - panel.offsetWidth));
  const row = player.getBoundingClientRect();
  const below = row.bottom + 5;
  const above = row.top - panel.offsetHeight - 5;
  const bottom = top + height - panel.offsetHeight;
  const y =
    below <= bottom
      ? below
      : above >= top
        ? above
        : Math.max(top, Math.min(bottom, rect.top - panel.offsetHeight / 2));
  panel.style.left = x + 'px';
  panel.style.top = y + 'px';
  panel.style.transformOrigin = rect.left + rect.width / 2 - x + 'px ' + (y < rect.top ? 'bottom' : 'top');
  if (sheetMotion.moves())
    panel.animate(
      [
        { opacity: 0.3, transform: 'translateY(-3px) scale(0.978)' },
        { opacity: 1, transform: 'none' },
      ],
      {
        duration: 170,
        easing: sheetMotion.ease,
      }
    );
}
