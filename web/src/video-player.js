'use strict';

// Only attachments rendered by this client share these controls. Embedded
// players and synchronized viewing have their own media lifecycle.
const attachmentVideos = new Map();
let playingVideo;

function attachmentVideoType(file) {
  if (isVoiceFile(file)) return '';
  const type = (file.mime || file.type || '').split(';', 1)[0].trim().toLowerCase();
  if (['video/mp4', 'video/webm', 'video/quicktime'].includes(type)) return type;
  if (!type || type === 'application/octet-stream') {
    if (/\.(?:mov|qt)$/i.test(file.name)) return 'video/quicktime';
    if (/\.m(?:p4|4v)$/i.test(file.name)) return 'video/mp4';
    if (/\.webm$/i.test(file.name)) return 'video/webm';
  }
  return !file.id && type.startsWith('video/') ? type : '';
}

function videoRow(file) {
  return `<div class="video-note" data-video="${file.id || 0}">
    <div class="attachment-film">
      <video preload="none" playsinline aria-label="${esc(file.name)}"></video>
      <div class="film-notice" role="status" hidden></div>
      <div class="film-tools">
        <button type="button" class="film-play" aria-label="${tr('Play video')}" title="${tr('Play video')}">${playbackDisc('film-glyph')}</button>
        <div class="film-timeline"><input type="range" min="0" max="1" value="0" step="0.05" disabled aria-label="${tr('Video position')}"></div>
        <div class="film-clock" aria-hidden="true"><span>0:00</span><span>–:––</span></div>
        <button type="button" class="film-speech voice-text" aria-expanded="false" aria-label="${tr('Transcribe')}" title="${tr('Transcribe')}">${icon('transcript', 24)}</button>
        <button type="button" class="film-size" aria-label="${tr('Full screen')}" title="${tr('Full screen')}">${icon('fullScreen', 21)}</button>
      </div>
    </div>
    <div class="voice-output" hidden></div>
  </div>`;
}

function pauseAttachmentVideo() {
  playingVideo?.pause();
}

function releaseStaleVideos(reset = false) {
  for (const movie of attachmentVideos.values()) {
    if (!reset && movie.current()) continue;
    movie.release();
  }
}

// The preview request must stay a range. Never silently turn a failed
// partial read into a complete download while scrolling a conversation.
async function readMediaBlob(file, signal, limit = 0) {
  if (
    !Number.isSafeInteger(file.id) ||
    file.id <= 0 ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > 64 * 1024 * 1024
  )
    throw { code: 'file' };
  const size = limit ? Math.min(limit, Math.floor(file.size * 0.75)) : file.size;
  try {
    const response = await fetch(fileURL(file.id, true), {
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
      headers: limit ? { Range: 'bytes=0-' + (size - 1) } : {},
    });
    if (
      !response.ok ||
      (limit &&
        (response.status !== 206 ||
          response.headers.get('Content-Range') !== `bytes 0-${size - 1}/${file.size}`)) ||
      (response.headers.has('Content-Length') && Number(response.headers.get('Content-Length')) !== size)
    ) {
      await response.body?.cancel();
      throw Error();
    }
    const blob = await response.blob();
    if (blob.size !== size) throw Error();
    const type = attachmentVideoType(file);
    return type && blob.type !== type ? blob.slice(0, blob.size, type) : blob;
  } catch {
    signal.throwIfAborted();
    throw { code: 'file' };
  }
}

function watchVideoNotes(log, signal) {
  const notes = new Set();
  function mount(note) {
    if (!notes.has(note) || !note.isConnected) return;
    const player = attachmentVideos.get(note);
    if (player) return player;
    const file = S.files.find((item) => item.id === Number(note.dataset.video));
    if (file && attachmentVideoType(file)) return mountAttachmentVideo(note, file, { inline: true });
  }
  const visibility = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const note = target.closest('.video-note');
        if (isIntersecting) mount(note)?.visible(true);
        else attachmentVideos.get(note)?.visible(false);
      }
    },
    { root: log }
  );
  // A tap or focus can arrive before the first intersection callback.
  for (const name of ['pointerdown', 'focusin'])
    log.addEventListener(
      name,
      (event) => {
        const note = event.target.closest('.video-note');
        if (note) mount(note);
      },
      { signal, capture: true }
    );
  function add(note) {
    if (notes.has(note) || !note.isConnected) return;
    notes.add(note);
    visibility.observe($('.attachment-film', note));
  }
  const changes = new MutationObserver((records) => {
    for (const note of notes) {
      if (log.contains(note)) continue;
      attachmentVideos.get(note)?.release();
      const film = $('.attachment-film', note);
      if (film) visibility.unobserve(film);
      notes.delete(note);
    }
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches('.video-note')) add(node);
        for (const note of $$('.video-note', node)) add(note);
      }
  });
  changes.observe(log, { childList: true, subtree: true });
  for (const note of $$('.video-note', log)) add(note);
  signal.addEventListener(
    'abort',
    () => {
      changes.disconnect();
      visibility.disconnect();
      for (const note of notes) attachmentVideos.get(note)?.release();
    },
    { once: true }
  );
}

// Chromium does not always expose audioTracks. Read only the MP4/MOV
// track directory, skipping media payloads. An unfamiliar layout leaves
// the decision to the browser's regular decoder.
async function movieHasAudio(video, blob, signal) {
  // WebKit can deliver loadedmetadata while its audioTracks is still empty.
  if (video.audioTracks?.length || video.mozHasAudio) return true;
  if (!['video/mp4', 'video/quicktime'].includes(blob.type)) {
    if (video.readyState >= 2 && (video.audioTracks || video.mozHasAudio === false)) return false;
    return;
  }
  const type = (data, offset) => String.fromCharCode(...new Uint8Array(data.buffer, offset, 4));
  for (let at = 0, count = 0; at + 8 <= blob.size && count < 64; count++) {
    const header = new DataView(await blob.slice(at, at + 8).arrayBuffer());
    signal.throwIfAborted();
    const length = header.getUint32(0);
    if (length < 8 || at + length > blob.size) return;
    if (type(header, 4) !== 'moov') {
      at += length;
      continue;
    }
    if (length > 4 * 1024 * 1024) return;
    const directory = new DataView(await blob.slice(at, at + length).arrayBuffer());
    signal.throwIfAborted();
    const tracks = [];
    function inspect(start, end, level) {
      const expected = ['trak', 'mdia', 'hdlr'][level];
      let matched = false;
      for (let i = start; i < end;) {
        if (i + 8 > end) return false;
        const size = directory.getUint32(i);
        if (size < 8 || i + size > end) return false;
        if (type(directory, i + 4) === expected) {
          matched = true;
          if (level < 2) {
            if (!inspect(i + 8, i + size, level + 1)) return false;
          } else {
            if (size < 20) return false;
            tracks.push(type(directory, i + 16));
          }
        }
        i += size;
      }
      return matched;
    }
    if (inspect(8, length, 0) && tracks.includes('vide')) return tracks.includes('soun');
    return;
  }
}

function mountAttachmentVideo(note, file, { inline = false, local = false, resume, reopen } = {}) {
  const scope = new AbortController();
  const { signal } = scope;
  const options = { signal };
  const owner = S.user?.id,
    space = S.sid,
    screen = turn;
  const available = () =>
    owner &&
    S.user?.id === owner &&
    S.sid === space &&
    turn === screen &&
    (local || S.files.some((item) => item.id === file.id));
  const current = () => !signal.aborted && note.isConnected && !note.closest('[inert]') && available();
  const film = $('.attachment-film', note),
    video = $('video', film);
  const play = $('.film-play', film),
    speech = $('.film-speech', film),
    size = $('.film-size', film);
  const slider = $('input', film),
    notice = $('.film-notice', film);
  const [elapsed, total] = $$('.film-clock span', film);
  let source,
    preview,
    url,
    loading,
    frame,
    expanded = false;
  let time = resume?.at || 0,
    duration = 0;

  function message(text) {
    notice.hidden = !text;
    notice.textContent = text;
  }
  function fit() {
    if (!video.videoWidth || !video.videoHeight) return;
    const portrait = video.videoHeight > video.videoWidth;
    if (film.classList.contains('portrait') === portrait) return;
    const log = note.closest('#log');
    const anchor = log && readingPosition(log);
    film.classList.toggle('portrait', portrait);
    if (anchor) restoreReading(log, anchor);
  }
  const media = {
    get duration() {
      return duration;
    },
    get currentTime() {
      return source === 'full' && video.readyState ? video.currentTime : time;
    },
    set currentTime(value) {
      time = value;
      if (source === 'full' && video.readyState) video.currentTime = value;
      else open(false);
    },
  };
  const position = bindRecordingSeek(slider, media, paint, options);
  function paint() {
    if (!duration) return;
    const seconds = position();
    slider.value = String(seconds);
    slider.style.setProperty('--video-progress', (100 * seconds) / duration + '%');
    const text = voiceTime(seconds);
    if (elapsed.textContent !== text) {
      elapsed.textContent = text;
      slider.setAttribute('aria-valuetext', text + ' / ' + total.textContent);
    }
  }
  function tick() {
    frame = 0;
    paint();
    if (!video.paused && !video.ended && !document.hidden && !reducedChatMotion.matches)
      frame = requestAnimationFrame(tick);
  }
  function reflect(event) {
    const active = reflectPlayback(play, video, event);
    play.title = active ? tr('Pause video') : tr('Play video');
    play.setAttribute('aria-label', play.title);
    if (!active && playingVideo === controller) playingVideo = null;
    if (frame) cancelAnimationFrame(frame);
    tick();
  }
  function pause() {
    video.pause();
    reflect();
  }
  function dropSource() {
    loading?.abort();
    loading = null;
    if (!source) return;
    time = media.currentTime;
    source = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (url) URL.revokeObjectURL(url);
    url = preview = null;
  }
  function attach(blob, partial = false) {
    source = partial ? 'preview' : 'full';
    video.preload = partial ? 'auto' : 'metadata';
    if (blob) {
      url = URL.createObjectURL(blob);
      video.src = url;
    } else video.src = fileURL(file.id, true);
  }
  async function loadPreview() {
    const job = new AbortController();
    loading = job;
    try {
      const blob = await readMediaBlob(file, job.signal, 256 * 1024);
      if (job !== loading || !current()) return;
      preview = blob;
      attach(blob, true);
    } catch {
      // The play button can still open the native stream without a preview.
    } finally {
      if (loading === job) loading = null;
    }
  }
  function start() {
    video.play().catch((error) => {
      if (!current() || error.name === 'AbortError' || playingVideo !== controller) return;
      pause();
      message(tr('Preview unavailable'));
    });
  }
  function open(run) {
    if (!current()) return;
    if (run) {
      stopVoicePlayback();
      pauseAttachmentVideo();
      playingVideo = controller;
      message('');
    }
    if (source !== 'full') {
      dropSource();
      if (run && duration && time >= duration) time = 0;
      attach(local ? file : null);
    }
    if (run) start();
  }
  function toggle() {
    if (!current()) return;
    if (playingVideo === controller && (!video.paused || loading)) pause();
    else open(true);
  }
  function visible(on) {
    if (!current() || expanded) return;
    if (on) {
      if (!source && !loading) loadPreview();
    } else {
      pause();
      dropSource();
    }
  }
  function unavailable() {
    if (!current()) return;
    if (source === 'preview') {
      // Some encoders keep the directory at the end of the file. The
      // complete stream remains available on the first explicit play.
      dropSource();
      return;
    }
    pause();
    message(tr('Preview unavailable'));
  }
  video.addEventListener(
    'error',
    () => {
      if (source && video.error) unavailable();
    },
    options
  );
  function metadata(event) {
    if (!current() || !source) return;
    fit();
    if (Number.isFinite(video.duration) && video.duration > 0) {
      duration = video.duration;
      slider.max = String(duration);
      slider.disabled = false;
      total.textContent = voiceTime(duration, true);
      slider.setAttribute('aria-valuetext', voiceTime(time) + ' / ' + total.textContent);
      if (event.type === 'loadedmetadata' && source === 'full' && time > 0)
        video.currentTime = Math.min(time, duration);
      paint();
    }
  }
  for (const name of ['loadedmetadata', 'durationchange']) video.addEventListener(name, metadata, options);
  video.addEventListener('resize', fit, options);
  video.addEventListener('timeupdate', paint, options);
  for (const name of ['play', 'playing', 'pause', 'ended']) video.addEventListener(name, reflect, options);
  reducedChatMotion.addEventListener('change', reflect, options);
  document.addEventListener('corona-call-audio', pause, options);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) pause();
    },
    options
  );
  video.onclick = play.onclick = toggle;

  function full(value) {
    expanded = value;
    for (const name of ['keydown', 'cancel']) {
      if (value) document.addEventListener(name, exit, { signal, capture: true });
      else document.removeEventListener(name, exit, true);
    }
    film.classList.toggle('expanded', value);
    size.title = value ? tr('Exit full screen') : tr('Full screen');
    size.setAttribute('aria-label', size.title);
    size.innerHTML = icon(value ? 'fitScreen' : 'fullScreen', 21);
    if (!value) {
      if (film.hasAttribute('popover')) {
        if (film.isConnected) film.hidePopover();
        film.removeAttribute('popover');
      }
      note.style.removeProperty('--frame-height');
    }
  }
  async function shrink() {
    if (document.fullscreenElement === film) await document.exitFullscreen().catch(() => {});
    full(false);
  }
  size.onclick = async () => {
    if (!current()) return;
    if (expanded) return shrink();
    note.style.setProperty('--frame-height', film.offsetHeight + 'px');
    full(true);
    if (document.fullscreenEnabled && film.requestFullscreen) {
      try {
        await film.requestFullscreen();
        if (!current() || !expanded) await shrink();
        return;
      } catch {
        // A web view may expose the API without granting fullscreen.
      }
    }
    // A top-layer fallback keeps our controls and the same media element
    // on phones where only the system video player can enter fullscreen.
    if (current() && expanded && film.showPopover) {
      film.setAttribute('popover', 'manual');
      film.showPopover();
    }
  };
  document.addEventListener(
    'fullscreenchange',
    () => {
      if (expanded && !document.fullscreenElement && !film.hasAttribute('popover')) full(false);
    },
    options
  );
  function exit(event) {
    if (!expanded || (event.type === 'keydown' && event.key !== 'Escape')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    shrink().then(() => {
      if (current()) size.focus({ preventScroll: true });
    });
  }
  speech.onclick = async () => {
    if (expanded) await shrink();
    if (!current()) return;
    voiceActions['voice-text'](file.id || 0, speech);
  };
  async function checkAudio(abort) {
    if (duration > 600) throw { code: 'long' };
    const blob = local ? file : preview || (await readMediaBlob(file, abort, 256 * 1024));
    if ((await movieHasAudio(video, blob, abort)) === false) throw { code: 'no-audio' };
  }
  async function sample(abort) {
    let blob = local ? file : await readMediaBlob(file, abort);
    if ((await movieHasAudio(video, blob, abort)) === false) throw { code: 'no-audio' };
    if (attachmentVideoType(file) === 'video/quicktime') {
      // Web Audio in WebKit accepts MPEG-4 audio from an ISO media
      // container but can reject the QuickTime brand. Keep all offsets
      // and the original movie intact. Only the decoder sees this view.
      const header = await blob.slice(4, 12).text();
      abort.throwIfAborted();
      if (header === 'ftypqt  ')
        blob = new Blob([blob.slice(0, 8), 'mp42', blob.slice(12)], { type: 'video/mp4' });
    }
    return { blob, duration };
  }
  function setup(language) {
    const at = media.currentTime;
    pause();
    speechSettings(file.id, speech, (installed) => {
      if (!available()) return;
      if (reopen) reopen({ at, language: installed ? language : null });
      else if (installed && current()) readTranscript(note, file.id, language);
    });
  }
  function release() {
    if (signal.aborted) return;
    scope.abort();
    if (activeSpeech?.note === note) cancelSpeech();
    if (playingVideo === controller) playingVideo = null;
    if (frame) cancelAnimationFrame(frame);
    if (expanded) shrink();
    video.onclick = play.onclick = speech.onclick = size.onclick = null;
    dropSource();
    attachmentVideos.delete(note);
  }
  const controller = { current, release, visible, file, pause, setup, sample, checkAudio };
  attachmentVideos.set(note, controller);
  window.addEventListener(
    'pagehide',
    (event) => {
      if (!event.persisted) return release();
      pause();
      dropSource();
    },
    options
  );
  if (!inline) {
    pauseAttachmentVideo();
    stopVoicePlayback();
    if (local || resume?.at) open(false);
    else loadPreview();
  }
  if (resume?.language) readTranscript(note, file.id, resume.language);
  return controller;
}
