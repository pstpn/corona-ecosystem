// Shared by the browser and the two native call views. No media starts on page load.
'use strict';

// ICE can finish while DTLS is still negotiating. Only use ICE as the
// readiness signal on WebViews that lack the aggregate connection state.
function coronaTransportConnected({ connectionState, iceConnectionState }) {
  if (['failed', 'disconnected', 'closed'].includes(iceConnectionState)) return false;
  if (connectionState != null) return connectionState === 'connected';
  return iceConnectionState === 'connected' || iceConnectionState === 'completed';
}

// Use a logarithmic range so quiet speech is visible. Zero is digital silence.
function coronaVolume(samples) {
  let power = 0;
  for (const value of samples) power += value * value;
  return Math.sqrt(power / samples.length);
}

function coronaMeterScale(rms) {
  if (!(rms > 0)) return 0;
  return Math.min(1, Math.max(0, 1 + Math.log10(rms) / 3));
}

function coronaVoiceLevel(rms, previous = 0, elapsedMs = 80) {
  // Let quiet speech open the ring, without lighting it up for digital noise.
  const level = rms > 0.0015 ? Math.min(1, Math.log10(rms / 0.0015) / 1.45) : 0;
  const decay = Math.exp(-Math.max(0, elapsedMs) / 180);
  return Math.max(level, previous * decay);
}

// Absence of browser statistics is not evidence that a sender is stuck.
// Compare counters only within one RTP source and one capture generation.
function coronaAudioSample(report, direction) {
  const outbound = direction === 'send';
  const type = outbound ? 'outbound-rtp' : 'inbound-rtp';
  for (const item of report.values()) {
    if (item.type !== type || (item.kind || item.mediaType) !== 'audio' || item.isRemote) continue;
    const count = outbound ? item.packetsSent : item.packetsReceived;
    if (Number.isFinite(count)) return { source: item.ssrc ?? item.id, count };
  }
  return null;
}
function coronaProgress(previous, current) {
  if (!previous || !current || previous.source !== current.source || current.count < previous.count)
    return null;
  return current.count > previous.count;
}
function coronaAudioHealth(last, current) {
  const sending = last?.mic === current.mic && current.mic ? coronaProgress(last.sent, current.sent) : null;
  const receiving =
    last?.speaker === current.speaker && current.speaker
      ? coronaProgress(last.received, current.received)
      : null;
  const playing = receiving === true && current.clock > last.clock + 0.025;
  return {
    ...current,
    sendStalls: sending === false ? last.sendStalls + 1 : 0,
    receiveStalls: receiving === false ? last.receiveStalls + 1 : 0,
    playStalls: receiving === true && !playing ? last.playStalls + 1 : 0,
  };
}
// Delivery and capture have different lifetimes. Stopping local capture
// must never wait for another peer's negotiation or a slow server reply.
function coronaMediaWriter(session, request, lifetime, report) {
  const ordered = Number.isSafeInteger(session.mediaRevision);
  let revision = ordered ? session.mediaRevision : 0;
  let active, queued, retry, deferred;
  function cancel() {
    clearTimeout(retry);
    active?.abort();
    active = queued = deferred = null;
  }
  lifetime.addEventListener('abort', cancel, { once: true });
  async function flush() {
    if (!queued || active || lifetime.aborted) return;
    const update = queued;
    queued = null;
    const controller = new AbortController();
    active = controller;
    // On an older server keep writes serialized. Only a versioned update
    // can safely bypass a request already being processed by the host.
    const timeout = ordered ? setTimeout(() => controller.abort(), 6000) : null;
    try {
      await request(update.body, controller.signal);
    } catch (error) {
      if (active !== controller || lifetime.aborted || queued) return;
      const transient = !error.code || error.code >= 500 || error.code === 429 || controller.signal.aborted;
      if (transient && update.attempt < 3) {
        const pause = 400 * 2 ** update.attempt++;
        retry = setTimeout(() => {
          queued = update;
          flush();
        }, pause);
      } else {
        if (transient) {
          deferred = update;
          if (update.recovered) update.retryAfter = performance.now() + 6000;
        }
        if (!transient || !update.recovered) report(error);
      }
    } finally {
      clearTimeout(timeout);
      if (active === controller) {
        active = null;
        if (queued) flush();
      }
    }
  }
  function write(media) {
    if (lifetime.aborted) return;
    clearTimeout(retry);
    deferred = null;
    const body = { action: 'media', peer: session.peer, key: session.key, ...media };
    if (ordered) {
      body.mediaRevision = ++revision;
      active?.abort();
      active = null;
    }
    queued = { body, attempt: 0 };
    flush();
  }
  // A poll can succeed while the separate media request is still failing.
  // Replay once on reconnection. After that only repair a confirmed mismatch
  // on a later poll. Rapid signaling and roster changes cannot flood the host.
  write.recover = (roster) => {
    if (!deferred || lifetime.aborted) return;
    if (deferred.recovered) {
      if (performance.now() < deferred.retryAfter) return;
      const self = roster?.find((person) => person.id === session.peer);
      if (
        !self ||
        !['screen', 'camera', 'mic'].some(
          (key) => key in deferred.body && typeof self[key] === 'boolean' && self[key] !== deferred.body[key]
        )
      )
        return;
    }
    queued = { ...deferred, recovered: true };
    deferred = null;
    flush();
  };
  return write;
}

// Senders are independent. If the OS briefly holds a camera during a
// device switch, the microphone and the presentation can still go live.
async function coronaReplaceTracks(peer, updates) {
  const results = await Promise.allSettled(
    updates.map(async ({ kind, source }) => {
      const sender = peer.sources[kind];
      if (peer.closed || sender.track === source) return;
      await sender.replaceTrack(source);
      delete peer.profiles[kind];
      delete peer.pressure[kind];
    })
  );
  return results.every((result) => result.status === 'fulfilled');
}

// The self view floats only in a two-person call. Re-grabbing a moving
// preview continues at its painted position, not at the last destination.
function movablePreview(view, stage, events) {
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'rtc-move';
  grip.setAttribute('aria-label', tr('Move my preview'));
  view.querySelector('video').after(grip);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let drag,
    flight,
    skipClick = false;
  function stopFlight() {
    flight?.cancel();
    flight = null;
  }
  function reset() {
    const held = drag;
    drag = null;
    stopFlight();
    view.style.removeProperty('translate');
    if (held) {
      skipClick = true;
      if (grip.hasPointerCapture(held.id)) grip.releasePointerCapture(held.id);
    }
  }
  function dock(left, top, animate = true) {
    const start = view.getBoundingClientRect();
    stopFlight();
    view.style.removeProperty('translate');
    view.classList.toggle('rtc-left', left);
    view.classList.toggle('rtc-upper', top);
    if (!animate || reduced.matches || document.hidden) return;
    const target = view.getBoundingClientRect();
    const x = start.left - target.left,
      y = start.top - target.top;
    if (!x && !y) return;
    const settle = view.animate(
      [
        { translate: x + 'px ' + y + 'px' },
        { translate: (left ? 3 : -3) + 'px ' + (top ? 3 : -3) + 'px', offset: 0.7 },
        { translate: '0px 0px' },
      ],
      { duration: 302, easing: 'ease-out' }
    );
    flight = settle;
    settle.onfinish = () => {
      if (flight === settle) flight = null;
    };
  }
  grip.onpointerdown = (event) => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    try {
      grip.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    skipClick = false;
    const start = view.getBoundingClientRect();
    stopFlight();
    const rect = view.getBoundingClientRect();
    const area = stage.getBoundingClientRect();
    const dx = start.left - rect.left,
      dy = start.top - rect.top;
    drag = {
      id: event.pointerId,
      x: event.clientX - dx,
      y: event.clientY - dy,
      dx,
      dy,
      minX: area.left + 12 - rect.left,
      maxX: area.right - 12 - rect.right,
      minY: area.top + 12 - rect.top,
      maxY: area.bottom - 12 - rect.bottom,
    };
    view.style.translate = dx + 'px ' + dy + 'px';
  };
  grip.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y;
    if (!skipClick && Math.hypot(dx - drag.dx, dy - drag.dy) < 4) return;
    skipClick = true;
    drag.dx = Math.min(drag.maxX, Math.max(drag.minX, dx));
    drag.dy = Math.min(drag.maxY, Math.max(drag.minY, dy));
    view.style.translate = drag.dx + 'px ' + drag.dy + 'px';
  };
  function finish(event) {
    if (drag?.id !== event.pointerId) return;
    const last = drag;
    drag = null;
    if (event.type !== 'pointerup') {
      skipClick = true;
      dock(view.classList.contains('rtc-left'), view.classList.contains('rtc-upper'));
    } else if (skipClick) dock(last.dx < (last.minX + last.maxX) / 2, last.dy < (last.minY + last.maxY) / 2);
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
    grip.addEventListener(name, finish, events);
  grip.onclick = (event) => {
    if (!skipClick || !event.detail) {
      const left = view.classList.contains('rtc-left'),
        top = view.classList.contains('rtc-upper');
      dock(!left, left ? !top : top, event.detail !== 0);
    }
    skipClick = false;
  };
  window.addEventListener('resize', reset, events);
  window.addEventListener('blur', reset, events);
  document.addEventListener('visibilitychange', reset, events);
  reduced.addEventListener('change', reset, events);
  events.signal.addEventListener('abort', reset, { once: true });
  return reset;
}

// A short platform label disambiguates two devices on the same account.
// Send only the label. iPads may request a desktop user agent.
function callPlatform(agent, touches) {
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touches > 1)) return 'iPad';
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/Android/.test(agent)) return 'Android';
  if (/Macintosh/.test(agent)) return 'Mac';
  if (/Windows/.test(agent)) return 'Windows';
  if (/Linux/.test(agent)) return 'Linux';
  return 'Browser';
}

function coronaRoom(host, options) {
  const { request, name, onClose, native = false } = options;
  const $ = (selector) => host.querySelector(selector);
  const icons = {
    movie: '<rect x="2.5" y="4.5" width="19" height="15" rx="4"/><path d="M10 9v6l5-3z"/>',
    reactions: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M15 4v16m0-8h7"/>',
    timerMovie: '<circle cx="12" cy="14" r="8"/><path d="M9.5 2h5M12 2v4m0 8 3-3m2-3 2-2"/>',
    broadcastMovie:
      '<path d="M2.5 9V6a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H15M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4M3 20h.01M11 8v6l5-3z"/>',
    together:
      '<path d="M3 9a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zM8 3h8a5 5 0 0 1 5 5v6M7.5 13h6m-3-3v6"/>',
    link: '<path d="m9 15 6-6m-4-3 2-2a5 5 0 0 1 7 7l-3 3m-4 4-2 2a5 5 0 0 1-7-7l3-3"/>',
    localMovie:
      '<path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M14 3v6h5M9 12l5 3-5 3z"/>',
    ballot:
      '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M7 9l1.5 1.5L11 7.8M14 9h3M7 15h1M11 15h6"/>',
    check: '<path d="M5 12l4.5 4.5L19 7"/>',
    settings:
      '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
    back: '<path d="m15 5-7 7 7 7"/>',
    hand: '<path d="M6 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v9a7 7 0 0 1-12 5l-4-6a1.6 1.6 0 0 1 2.5-2L7 15"/>',
    invite: '<path d="M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20a7 7 0 0 1 14 0M19 6v7m-3.5-3.5h7"/>',
    saver: '<path d="M4 20v-3m5 3v-8m5 8V8m5 12V4" stroke-width="2.6"/>',
    mic: '<path d="M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
    camera: '<path d="M3 5h12v14H3zM15 10l6-4v12l-6-4"/>',
    flip: '<path d="M20 6h-4l-2-3h-4L8 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-4 5a4 4 0 1 0 0 4m-3-4h3V8"/>',
    display: '<rect x="2" y="3" width="20" height="15" rx="2"/><path d="M12 14V7m-3 3 3-3 3 3M7 21h10"/>',
    presentation:
      '<rect x="2" y="3" width="20" height="15" rx="2"/><path d="M7 21h10"/><path class="rtc-share-arrow" d="M12 14V7m-3 3 3-3 3 3"/><rect class="rtc-share-stop" x="9" y="7.5" width="6" height="6" rx="1" fill="currentColor" stroke="none"/>',
    leave: '<path d="M2 14c0-6 20-6 20 0v2l-5 1-1-3a15 15 0 0 0-8 0l-1 3-5-1Z"/>',
    sound: '<path d="M2 10h4l5-5v14l-5-5H2Zm13-1q3 3 0 6m4-9q5 6 0 12"/>',
    close: '<path d="M5 5l14 14m0-14L5 19"/>',
    shrink: '<path d="M5 12h14"/>',
    recover: '<path d="M4 4v6h6M4 10a8.6 8.6 0 1 1 1.5 7"/>',
    pip: '<rect x="2" y="4" width="20" height="16" rx="3"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/>',
    expand: '<path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/>',
    restore: '<path d="M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4"/>',
    minus: '<path d="M5 12h14"/>',
    plus: '<path d="M5 12h14m-7-7v14"/>',
    rotate: '<path d="M4 10V4h6M4 10a8.6 8.6 0 1 1 1.5 7"/><rect x="10" y="9" width="6" height="7" rx="1"/>',
  };
  function glyph(id, off = false) {
    return `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[id]}${off ? '<path class="media-off" d="M3 3l18 18"/>' : ''}</svg>`;
  }
  const control = (id, title) =>
    `<button type="button" class="rtc-button" data-rtc="${id}" title="${title}" aria-label="${title}">${glyph(id === 'display' ? 'presentation' : id, id === 'mic' || id === 'camera')}</button>`;
  const deviceLabels = { audio: tr('Microphone'), output: tr('Audio output'), video: tr('Camera') };
  const deviceRow = (kind) =>
    `<button type="button" class="rtc-device rtc-row" data-device="${kind}" disabled><b>${deviceLabels[kind]}</b><span>${tr('Loading…')}</span></button>`;
  host.innerHTML = `    <div class="rtc-top"><div class="rtc-tools">${control('shrink', tr('Minimize call'))}</div><div class="rtc-title"><button type="button" class="rtc-info" disabled data-rtc="details" aria-expanded="false" title="${tr('Connection details')}" aria-description="${tr('Connection details')}"><strong></strong><span class="rtc-summary"><span class="rtc-state" role="status">${tr('Ready to join')}</span><span class="rtc-path" hidden></span><time></time></span></button></div>
      <div class="rtc-tools"><button type="button" data-rtc="recover" aria-label="${tr('Retry')}" title="${tr('Retry')}" hidden>${glyph('recover')}<span>${tr('Retry')}</span></button>
        <button type="button" data-ballot="open" aria-haspopup="dialog" aria-expanded="false" aria-label="${tr('Together')}" title="${tr('Together')}" hidden>${glyph('together')}<span>${tr('Together')}</span></button>
        ${control('settings', tr('Call settings'))}${control('close', tr('Close call'))}</div>
    </div>
    <div class="rtc-shade" hidden aria-hidden="true"></div>
    <div class="rtc-ballot rtc-dialog" role="dialog" aria-modal="true" aria-labelledby="rtc-activity-title" hidden>
      <header role="presentation"><button type="button" data-ballot="back" hidden aria-label="${tr('Back')}">${glyph('back')}</button><b id="rtc-activity-title" role="heading" aria-level="2" aria-live="polite"></b>
        <button type="button" data-ballot="dismiss" aria-label="${tr('Close')}">${glyph('close')}</button>
      </header>
    </div>
    <button type="button" data-ballot="prompt" aria-live="polite" hidden><b></b><span></span></button>
    <button type="button" data-watch="prompt" aria-live="polite" hidden><b></b><span></span></button>
    <div class="rtc-details rtc-dialog" role="dialog" aria-modal="true" aria-labelledby="rtc-settings-title" hidden>
      <header role="presentation"><button type="button" class="rtc-back" data-pane="audio" aria-label="${tr('Back')}" hidden>${glyph('back')}</button><b id="rtc-settings-title" role="heading" aria-level="2" aria-live="polite">${tr('Settings')}</b><button type="button" data-rtc="dismiss" aria-label="${tr('Close')}">${glyph('close')}</button></header>
      <div data-section="audio">
       <div class="rtc-inputs" data-devices="audio">
        ${deviceRow('audio')}
        <div class="rtc-reading" hidden>
          <div><span>${tr('Input level')}</span><b aria-hidden="true"></b></div>
          <div class="rtc-meter" role="meter" aria-label="${tr('Input level')}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
        </div>
        ${deviceRow('output')}
        <p class="rtc-output-note" id="rtc-output-note" hidden>${tr('If you disconnect a headset, sound may switch to the speaker.')}</p>
       </div>
       <div class="rtc-inputs" data-devices="video">
        ${deviceRow('video')}
        <label class="rtc-row rtc-mirror-row">${tr('Mirror my preview')}<input type="checkbox" class="rtc-mirror-choice"></label>
        <button class="rtc-row" data-rtc="saver" aria-pressed="false">${tr('Quality')}<span>${tr('Auto')}</span></button>
       </div>
       <div class="rtc-secondary">
        <button class="rtc-row" type="button" data-pane="processing">${glyph('settings')}${tr('Audio processing')}</button>
        <button class="rtc-row" type="button" data-pane="network">${glyph('saver')}${tr('Connection')}</button>
       </div>
      </div>
      <div data-section="processing" hidden>
       <div class="rtc-voice-options"></div>
       <p class="rtc-footnote">${tr('This device controls audio processing.')}</p>
      </div>
      <div data-section="choice" hidden class="rtc-options"></div><div data-section="network" hidden>
       <p class="rtc-alone">${tr('Waiting for others')}</p>
       <ul class="rtc-links"></ul>
       <button type="button" data-meeting="route" hidden>${tr('Retry via TURN')}</button>
       <button type="button" data-rtc="retry" hidden>${tr('Reconnect')}</button>
       <details class="rtc-network-more"><summary>${tr('Network details')}</summary>
        <p class="rtc-direction"></p><p class="rtc-relay"></p><p class="rtc-why"></p><div class="rtc-metrics"></div>
       </details>
      </div>
      <p class="rtc-feedback" role="status" hidden></p>
    </div>
    <div class="rtc-scene">
      <section class="rtc-theater" aria-label="${tr('Watch together')}" hidden>
        <div class="movie-screen"></div>
        <div class="movie-controls">
          <button type="button" data-watch="fold" aria-label="${tr('Return to call')}" title="${tr('Return to call')}">${glyph('restore')}</button>
          <div><span class="movie-status"></span><span class="movie-time"></span></div>
          <button type="button" data-watch="faces" aria-pressed="true" aria-label="${tr('Hide participants')}" title="${tr('Hide participants')}">${glyph('reactions')}</button>
          <button type="button" data-watch="sync">${tr('Catch up')}</button>
          <button type="button" data-watch="stop">${tr('End for everyone')}</button>
        </div>
      </section>
      <div class="rtc-stage" data-total="0" data-shares="0"><div class="rtc-screens"></div><div class="rtc-faces"></div></div>
    </div>
    <div class="rtc-lobby"><div class="rtc-orb" aria-hidden="true"></div>
      <div class="rtc-preview" hidden><video autoplay playsinline muted></video><meter aria-label="${tr('Microphone')}" max="1"></meter></div>
      <h2>${tr('Join the conversation')}</h2><p></p><div class="rtc-start">
      <button data-rtc="audio">${glyph('mic')} ${tr('Join')}</button></div>
      <button class="rtc-listen" data-rtc="listen">${tr('Listen only')}</button>
      <button type="button" data-rtc="preview">${tr('Check camera and mic')}</button>
    </div>
    <button class="rtc-cancel-share" type="button" data-rtc="cancel-share" hidden>${tr('Cancel screen sharing')}</button>
    <div class="rtc-sharing" role="status" hidden>${tr('You are sharing your screen')}</div>
    <div class="rtc-notice" role="status" hidden></div>
    <button class="rtc-playback" data-rtc="sound" hidden>${glyph('sound')}${tr('Enable playback')}</button>
    <div class="rtc-transfer" hidden></div>
<div class="rtc-bottom" hidden>
      ${control('mic', tr('Mute microphone'))}${control('camera', tr('Turn on camera'))}${control('flip', tr('Switch camera'))}
      ${(native ? options.screenSource : navigator.mediaDevices?.getDisplayMedia) ? control('display', tr('Share screen')) : ''}
      ${control('hand', tr('Raise hand'))}${control('invite', tr('Invite to call'))}
      ${control('leave', tr('End call'))}
    </div><div class="rtc-people rtc-dialog" role="dialog" aria-modal="true" aria-label="${tr('Invite to call')}" hidden><header><b>${tr('Invite to call')}</b><button type="button" data-meeting="done" aria-label="${tr('Close')}">${glyph('close')}</button></header><div class="rtc-guests" hidden></div><div class="rtc-contacts"></div><p class="rtc-feedback" role="status" hidden></p></div>`;
  const button = (id) => $('[data-rtc="' + id + '"]');
  button('shrink').hidden = true;
  function pulse(element) {
    if (host.dataset.modality === 'keyboard' || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    element.animate(
      { transform: ['translateY(3px)', 'none'], opacity: [0.72, 1] },
      { duration: 175, easing: 'cubic-bezier(.16,.88,.25,1)' }
    );
  }
  $('.rtc-top strong').textContent = name;
  $('.rtc-lobby p').textContent = tr('Change your microphone or camera at any time.');
  const device = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  let session,
    active = false,
    destroyed = false,
    serial = 0,
    version = 0,
    peers = [],
    audio = null,
    camera = null,
    screen = null,
    facing = 'user',
    clock = null,
    noticeTimer,
    joining = false;
  const connections = new Map(),
    tiles = new Map(),
    hidden = new AbortController();
  host.addEventListener(
    'change',
    (e) => {
      if (e.target.matches('input[type=checkbox]') && !e.target.closest('.rtc-details'))
        pulse(e.target.closest('label')?.querySelector('span') || e.target);
    },
    { signal: hidden.signal }
  );
  // Skip the illustration entirely when joining directly with a chosen mode.
  // Stop drawing before requesting capture or creating any peer connections.
  let lobby;
  function showRing() {
    if (typeof sculpture !== 'function') return;
    requestAnimationFrame(() => {
      if (!joining && !active && !destroyed && !lobby)
        lobby = sculpture($('.rtc-orb'), { scale: 0.84, fps: 20, lobby: true });
    });
  }
  showRing();
  const panel = $('.rtc-details'),
    trigger = button('details');
  let detailTimer,
    querying = false,
    paneVisit = 0,
    routeChange = Promise.resolve(),
    deviceVersion = 0;
  // A device choice never unmutes a participant or opens a camera.
  const selected = { audio: '', video: '', output: '' };
  const settings = button('settings');
  settings.setAttribute('aria-expanded', 'false');
  settings.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-haspopup', 'dialog');
  const lastDevice = {};
  panel.querySelector('.rtc-network-more summary').onclick = () => sheetMotion.beginChange(panel);
  let selectedPane = 'audio',
    lastTrigger = settings,
    heldMic = null;
  const sections = [...panel.querySelectorAll('[data-pane]')];
  function showPane(key, title) {
    paneVisit++;
    if (key !== selectedPane) sheetMotion.beginChange(panel);
    selectedPane = key;
    deviceVersion++;
    panel.querySelector('.rtc-feedback').hidden = true;
    if (key === 'audio' && analyzerContext?.state !== 'running') analyzerContext?.resume().catch(() => {});
    panel.querySelector('header b').textContent =
      title ||
      (key === 'network' ? tr('Connection') : key === 'processing' ? tr('Audio processing') : tr('Settings'));
    panel.querySelector('[data-pane=audio]').hidden = !paneHistory.length;
    for (const section of panel.querySelectorAll('[data-section]'))
      section.hidden = section.dataset.section !== key;
    panel.scrollTop = 0;
    clearInterval(detailTimer);
    if (key === 'network') {
      refreshStats();
      detailTimer = setInterval(refreshStats, 2200);
    } else if (key === 'audio' || key === 'processing') return refreshDevices();
  }
  for (const choice of sections)
    choice.onclick = () => {
      if (choice.dataset.pane === 'audio') return backPane();
      paneHistory.push({ pane: selectedPane, button: choice, top: panel.scrollTop });
      showPane(choice.dataset.pane);
      panel.querySelector('.rtc-back').focus({ preventScroll: true });
    };
  function showDetails(show, focus = false, from = trigger) {
    paneVisit++;
    clearInterval(detailTimer);
    deviceVersion++;
    if (show) {
      meeting.hideContacts();
      lastTrigger = from;
    }
    panel.hidden = !show;
    if (show) {
      paneHistory.length = 0;
      showPane(from === trigger ? 'network' : 'audio');
    }
    setSheet(show ? panel : null, () => {
      const top = panel.scrollTop;
      panel.hidden = false;
      setSheet(panel);
      lastTrigger.setAttribute('aria-expanded', 'true');
      showPane(selectedPane, panel.querySelector('header b').textContent);
      if (selectedPane === 'choice') refreshDevices();
      panel.scrollTop = top;
      button('dismiss').focus({ preventScroll: true });
    });
    for (const entry of [trigger, settings])
      entry.setAttribute('aria-expanded', String(show && entry === from));
    if (!show) {
      if (focus) lastTrigger.focus({ preventScroll: true });
      return;
    }
    button('dismiss').focus({ preventScroll: true });
  }
  settings.onclick = () => showDetails(panel.hidden || lastTrigger !== settings, true, settings);
  const preferenceContainer = $('.rtc-voice-options');
  const capabilities = navigator.mediaDevices?.getSupportedConstraints?.() || {};
  for (const [key, title] of [
    ['noiseSuppression', tr('Noise suppression')],
    ['echoCancellation', tr('Echo cancellation')],
    ['autoGainControl', tr('Auto gain')],
  ]) {
    if (!capabilities[key] || (key === 'echoCancellation' && options.systemEcho)) continue;
    const label = document.createElement('label'),
      toggle = document.createElement('input');
    label.className = 'rtc-row';
    toggle.type = 'checkbox';
    toggle.dataset.processing = key;
    toggle.checked = true;
    toggle.onchange = async () => {
      const next = toggle.checked;
      toggle.disabled = true;
      try {
        const track = audio;
        if (live(track)) {
          await track.applyConstraints({ ...track.getConstraints(), [key]: { exact: next } });
          const actual = track.getSettings()[key];
          if (typeof actual === 'boolean' && actual !== next) throw Error('Unsupported setting');
        }
        audioConstraints[key] = next;
      } catch {
        toggle.checked = !next;
        tell(tr('This device controls audio processing.'));
      } finally {
        toggle.disabled = false;
      }
    };
    if (key === 'echoCancellation') {
      const copy = document.createElement('span'),
        tip = document.createElement('small');
      tip.textContent = tr('Reduces the sound your speaker sends back to others.');
      copy.append(title, tip);
      label.append(copy, toggle);
    } else label.append(title, toggle);
    preferenceContainer.append(label);
  }
  const inputMeter = $('.rtc-meter'),
    inputReading = $('.rtc-reading b');
  const mirrorChoice = $('.rtc-mirror-choice');
  let mirrorFront = native || matchMedia('(pointer:coarse)').matches;
  function syncMirror(track) {
    const actual = track?.getSettings?.().facingMode || facing;
    mirrorChoice.disabled = actual !== 'user';
    mirrorChoice.checked = !mirrorChoice.disabled && mirrorFront;
    host.classList.toggle('rtc-mirror-preview', mirrorChoice.checked);
    tiles.get(session?.peer)?.classList.toggle('rtc-mirror', mirrorChoice.checked);
  }
  syncMirror();
  mirrorChoice.onchange = () => {
    if (!mirrorChoice.disabled) mirrorFront = mirrorChoice.checked;
    syncMirror(camera);
  };
  function showLevel(rms) {
    const level = Math.round(coronaMeterScale(rms) * 100);
    if (inputMeter.getAttribute('aria-valuenow') !== String(level)) {
      inputMeter.setAttribute('aria-valuenow', String(level));
      inputMeter.style.setProperty('--reading', String(level / 100));
    }
    const value = !live(audio)
      ? ''
      : rms == null
        ? '…'
        : rms < 0.001
          ? '−∞ ' + tr('dB')
          : Math.round(20 * Math.log10(rms)) + ' ' + tr('dB');
    if (inputReading.textContent !== value) {
      inputReading.textContent = value;
      inputMeter.setAttribute('aria-valuetext', value || tr('Microphone is off'));
      inputMeter.title = value || tr('Microphone is off');
    }
  }
  async function changeInput(kind, id, track) {
    if (!live(track) || track === heldMic) {
      if (kind === 'audio') releaseParked();
      // Space-to-talk releases the original track on keyup. A new input
      // should only be opened at the next explicit unmute.
      selected[kind] = id;
      return;
    }
    const next = await capture(kind, id);
    if (!next) return;
    if (!active || track !== (kind === 'audio' ? audio : camera)) {
      next.stop();
      return;
    }
    selected[kind] = id;
    if (kind === 'audio') audio = next;
    else {
      if (id) options.cameraSource?.()?.stop();
      camera = next;
      syncMirror(camera);
    }
    track.onended = null;
    track.stop();
    publish();
  }
  // Native capture can hold only one lens at a time. A choice made with
  // video off changes the preference and mirror, never the capture state.
  async function switchLens(next) {
    facing = next;
    selected.video = '';
    if (live(camera)) {
      camera.onended = null;
      options.cameraSource?.()?.stop();
      camera.stop();
      camera = null;
      camera = await capture('video');
    }
    if (!destroyed) syncMirror(camera);
  }
  async function chooseLens(next) {
    if (button('camera').disabled || button('flip').disabled) return;
    if (!live(camera)) return switchLens(next);
    button('camera').disabled = button('flip').disabled = true;
    try {
      await switchLens(next);
    } finally {
      button('camera').disabled = button('flip').disabled = false;
      if (active) publish();
    }
  }
  async function chooseOutput(id) {
    const changed = [];
    try {
      for (const peer of connections.values()) {
        const media = peer.playback;
        if (!media?.setSinkId) continue;
        await media.setSinkId(id);
        changed.push(media);
      }
      selected.output = id;
    } catch (error) {
      await Promise.allSettled(changed.map((m) => m.setSinkId(selected.output)));
      throw error;
    }
  }
  const optionIds = new WeakMap();
  const deviceOptions = $('.rtc-options');
  const reading = $('.rtc-reading');
  $('[data-device=audio] b').append(reading);
  function showDevices(row, entries, current, change, refresh = false) {
    const key = row.dataset.device;
    const visit = paneVisit;
    const here = () => !destroyed && !panel.hidden && visit === paneVisit;
    let busy = false;
    async function choose(index, option) {
      if (busy || !here() || option.disabled) return;
      if (index === current) return backPane();
      busy = true;
      option.setAttribute('aria-busy', 'true');
      panel.querySelector('.rtc-feedback').hidden = true;
      try {
        // A headset can change both routes. Never let a late response from
        // one picker close the next one or move focus out of it.
        const request = routeChange.then(() => {
          if (here()) return change(entries[index].deviceId);
        });
        routeChange = request.catch(() => {});
        await request;
      } catch (e) {
        if (here()) {
          tell(errorText(e));
          option.focus({ preventScroll: true });
        }
        return;
      } finally {
        busy = false;
        option.removeAttribute('aria-busy');
      }
      if (!here()) {
        if (!destroyed && !panel.hidden && selectedPane === 'audio') refreshDevices();
        return;
      }
      backPane();
    }
    // A hot-plug can reorder every row. Preserve the focused device by
    // identity, or return to Back if it is gone. Never select its neighbour.
    const focused = optionIds.get(document.activeElement);
    if (refresh) sheetMotion.beginChange(panel);
    const buttons = entries.map((entry, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      optionIds.set(option, entry.deviceId);
      option.className = 'rtc-option';
      option.textContent = entry.label;
      option.disabled = !!entry.disconnected;
      option.setAttribute('aria-pressed', String(index === current));
      if (entry.disconnected && entry.name) option.append(' · ', entry.name);
      else if (index === current && !entry.disconnected)
        option.insertAdjacentHTML('beforeend', glyph('check'));
      option.onclick = () => choose(index, option);
      return option;
    });
    deviceOptions.replaceChildren(...buttons);
    if (key === 'output') {
      const tip = document.createElement('p');
      tip.className = 'rtc-footnote';
      tip.textContent = $('.rtc-output-note').textContent;
      deviceOptions.append(tip);
    }
    if (refresh && focused === undefined) return;
    const target = buttons[refresh ? entries.findIndex((entry) => entry.deviceId === focused) : current];
    (target && !target.disabled ? target : panel.querySelector('.rtc-back')).focus();
  }
  async function refreshDevices() {
    if (destroyed || panel.hidden || selectedPane === 'network') return;
    const generation = ++deviceVersion;
    const useRoutes = native && active && options.audioDevices;
    const nativeLens = native && active && options.cameraSource?.();
    const [devices, routes] = await Promise.all([
      useRoutes && nativeLens && !window.CoronaAndroid
        ? []
        : navigator.mediaDevices?.enumerateDevices?.().catch(() => []) || [],
      useRoutes ? options.audioDevices().catch(() => null) : null,
    ]);
    if (destroyed || generation !== deviceVersion || panel.hidden) return;
    const initial = { label: tr('System default'), deviceId: '' };
    const named = (kind) => devices.filter((entry) => entry.kind === kind && entry.deviceId && entry.label);
    // Keep the three trigger buttons mounted during hot-plug and route
    // changes. Their labels can wrap without moving focus to another row.
    const add = (key, entries, value, change) => {
      const row = $('[data-device="' + key + '"]');
      const text = row.querySelector(':scope > span');
      const prior = lastDevice[key];
      let current = entries.findIndex((entry) => entry.deviceId === value);
      if (current < 0 && value) {
        const name = prior?.deviceId === value ? prior.label : '';
        entries = [
          ...entries,
          { label: tr('Device disconnected'), name, disconnected: true, deviceId: value },
        ];
        current = entries.length - 1;
      }
      if (current < 0) current = 0;
      const chosen = entries[current];
      const label = deviceLabels[key];
      if (text.textContent !== chosen.label && selectedPane === 'audio') sheetMotion.beginChange(panel);
      if (key === 'output') {
        const warning = $('.rtc-output-note');
        const lost =
          routes?.devices && prior?.deviceId && !entries.some((entry) => entry.deviceId === prior.deviceId);
        const builtIn =
          (!chosen.deviceId && chosen.label === initial.label) ||
          chosen.deviceId === 'speaker' ||
          chosen.label === tr('Speaker');
        warning.hidden = !lost && !chosen.disconnected && builtIn;
        if (warning.hidden) row.removeAttribute('aria-describedby');
        else row.setAttribute('aria-describedby', warning.id);
      }
      if (!chosen.disconnected) lastDevice[key] = chosen;
      text.textContent = chosen.label;
      if (entries.length <= 1 && row === document.activeElement)
        button('dismiss').focus({ preventScroll: true });
      row.disabled = entries.length <= 1;
      row.dataset.index = String(current);
      row.toggleAttribute('data-disconnected', !!chosen.disconnected);
      // The visible label and value already name the button. Only add the
      // disconnected device's previous name as extra context.
      if (chosen.name && chosen.name !== chosen.label) row.setAttribute('aria-description', chosen.name);
      else row.removeAttribute('aria-description');
      if (row.disabled) row.removeAttribute('aria-haspopup');
      else row.setAttribute('aria-haspopup', 'dialog');
      row.onclick = () => {
        paneHistory.push({ pane: selectedPane, button: row, top: panel.scrollTop });
        showPane('choice', label);
        showDevices(row, entries, current, change);
      };
      if (
        selectedPane === 'choice' &&
        paneHistory.at(-1)?.button === row &&
        !deviceOptions.querySelector('[aria-busy=true]')
      )
        showDevices(row, entries, current, change, true);
    };
    function input(kind, track) {
      const entries = named(kind + 'input');
      const actual = track?.getSettings?.().deviceId;
      if (track?.label && !entries.some((entry) => entry.deviceId === actual))
        entries.unshift({ deviceId: actual || '', label: track.label });
      if (
        !entries.length ||
        (!entries.some((entry) => !entry.deviceId || entry.deviceId === 'default') &&
          (entries.length > 1 || selected[kind]))
      )
        entries.unshift(initial);
      add(kind, entries, actual || selected[kind], (id) =>
        changeInput(kind, id, kind === 'audio' ? audio : camera)
      );
    }
    if (routes?.devices?.length && routes.outputs?.length) {
      add('audio', routes.devices, routes.selected, (id) => options.audioDevices(id));
      add('output', routes.outputs, routes.output, (id) => options.audioDevices(undefined, undefined, id));
    } else {
      input('audio', audio);
      if (routes?.devices?.length)
        add('output', routes.devices, routes.selected, (id) => options.audioDevices(id));
      else {
        const outputs =
          typeof HTMLMediaElement.prototype.setSinkId === 'function'
            ? named('audiooutput').filter((entry) => entry.deviceId !== 'default')
            : [];
        add('output', [initial, ...outputs], selected.output, chooseOutput);
      }
    }
    if (nativeLens || (native && capabilities.facingMode && !named('videoinput').length)) {
      add(
        'video',
        [
          { deviceId: 'user', label: tr('Front camera') },
          { deviceId: 'environment', label: tr('Rear camera') },
        ],
        camera?.getSettings?.().facingMode || facing,
        chooseLens
      );
    } else input('video', camera);
    let gain = preferenceContainer.querySelector('.rtc-gain');
    if (Number.isFinite(routes?.gain)) {
      if (!gain) {
        gain = document.createElement('label');
        gain.className = 'rtc-row rtc-gain';
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '0';
        slider.max = '100';
        slider.step = '1';
        slider.onchange = async () => {
          try {
            await options.audioDevices(undefined, Number(slider.value) / 100);
          } catch {
            tell(tr('This microphone uses automatic gain.'));
          } finally {
            refreshDevices();
          }
        };
        gain.append(tr('Input gain'), slider);
        preferenceContainer.prepend(gain);
      }
      gain.querySelector('input').value = String(Math.round(routes.gain * 100));
    } else gain?.remove();
    for (const toggle of preferenceContainer.querySelectorAll('input[data-processing]')) {
      const key = toggle.dataset.processing;
      const actual = audio?.getSettings?.()[key];
      const choices = audio?.getCapabilities?.()[key];
      toggle.checked = typeof actual === 'boolean' ? actual : audioConstraints[key];
      toggle.disabled = Array.isArray(choices) && (!choices.includes(true) || !choices.includes(false));
    }
    showLevel(null);
    reading.hidden = !live(audio);
  }
  async function refreshStats() {
    if (querying || !active || panel.hidden || document.hidden || !host.getClientRects().length) return;
    querying = true;
    try {
      const rows = await Promise.all(
        [...connections.values()].map(async (peer) => {
          const info = peers.find((item) => item.id === peer.id);
          let stats = {};
          try {
            stats = await linkMetrics(peer);
          } catch {}
          if (peer.closed || !info) return;
          const row = document.createElement('li'),
            name = document.createElement('b'),
            route = document.createElement('span'),
            metrics = document.createElement('small');
          name.textContent = participantName(info);
          route.textContent = peer.failed
            ? tr('Not connected')
            : stats.route === 'TURN'
              ? tr('Via TURN')
              : stats.route === 'direct'
                ? tr('Direct link')
                : tr('Connecting…');
          const fields = [];
          if (Number.isFinite(stats.rtt))
            fields.push(tr('Round trip') + ' ' + Math.round(stats.rtt * 1000) + ' ' + tr('ms'));
          if (Number.isFinite(stats.jitter))
            fields.push(tr('Jitter') + ' ' + Math.round(stats.jitter * 1000) + ' ' + tr('ms'));
          const feeds = Object.entries(stats.incoming || {});
          for (const [kind, stream] of feeds) {
            const source = kind === 'display' || (!peer.split && info?.screen) ? tr('Screen') : tr('Camera');
            const resolution = stream.height ? stream.height + 'p · ' : '';
            fields.push(source + ' ↓ ' + resolution + Math.round(stream.fps) + ' ' + tr('fps'));
          }
          if (!feeds.length && Number.isFinite(stats.fps))
            fields.push('↓ ' + Math.round(stats.fps) + ' ' + tr('fps'));
          const loss = coronaLoss(stats);
          if (Number.isFinite(loss))
            fields.push(
              tr('Loss') + ' ' + (loss * 100).toLocaleString(lang, { maximumFractionDigits: 1 }) + '%'
            );
          if (stats.height && (peer.sources.video?.track || peer.sources.display?.track))
            fields.push('↑ ' + stats.height + 'p');
          metrics.textContent = fields.join(' · ');
          row.append(name, route);
          if (fields.length) {
            metrics.dataset.name = participantName(info);
            row.append(metrics);
          }
          return row;
        })
      );
      if (panel.hidden || !active || selectedPane !== 'network') return;
      const list = $('.rtc-links');
      if (list.childElementCount !== rows.length) sheetMotion.beginChange(panel);
      list.replaceChildren(...rows.filter(Boolean));
      $('.rtc-alone').hidden = !!list.childElementCount;
      const metrics = $('.rtc-metrics');
      metrics.replaceChildren(
        ...[...list.querySelectorAll('small')].map((entry) => {
          const item = document.createElement('div'),
            label = document.createElement('b');
          label.textContent = entry.dataset.name;
          item.append(label, entry);
          return item;
        })
      );
    } finally {
      querying = false;
    }
  }
  const events = { signal: hidden.signal };
  const shade = $('.rtc-shade');
  let pressedShade = false;
  // Touch browsers can defer :active until the finger lifts. Give the
  // physical press immediate feedback, without firing its action early.
  let pressed;
  function releasePress() {
    pressed?.button.removeAttribute('data-touching');
    pressed = null;
  }
  host.addEventListener(
    'pointermove',
    (event) => {
      if (
        pressed?.id === event.pointerId &&
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 12
      )
        releasePress();
    },
    events
  );
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    window.addEventListener(
      name,
      (event) => {
        if (pressed?.id === event.pointerId) releasePress();
      },
      { ...events, capture: true }
    );
  }
  window.addEventListener('blur', releasePress, events);
  document.addEventListener('visibilitychange', releasePress, events);
  hidden.signal.addEventListener('abort', releasePress, { once: true });
  // Restoring focus inside a sheet must keep keyboard navigation available.
  // Pointer users already see the pressed state under their finger.
  host.addEventListener(
    'pointerdown',
    (event) => {
      host.dataset.modality = 'pointer';
      pressedShade = event.target === shade;
      releasePress();
      const target = event.target.closest('button:enabled');
      if (target && event.isPrimary && event.pointerType === 'touch' && event.buttons) {
        pressed = { button: target, id: event.pointerId, x: event.clientX, y: event.clientY };
        target.setAttribute('data-touching', '');
      }
    },
    { ...events, capture: true }
  );
  document.addEventListener(
    'keydown',
    () => {
      host.dataset.modality = 'keyboard';
    },
    { ...events, capture: true }
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!active || destroyed || document.hidden) return;
      resumeCall();
    },
    events
  );
  navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices, events);
  const sheetMotion = callSheetMotion(host, shade, events);
  let activeSheet = null;
  const paneHistory = [];
  function setSheet(current, restore) {
    if (current) pressedShade = false;
    else if (activeSheet === $('.rtc-people')) restore = () => meeting.contacts();
    activeSheet = current;
    silk.cover(!!current);
    if (!destroyed) sheetMotion.enter(current, restore);
    for (const child of host.children) {
      if (child === shade || child.tagName === 'AUDIO') continue;
      child.inert = child.hasAttribute('data-dismissing') || (!!current && child !== current);
    }
  }
  function goBack() {
    if (movie.previous()) return true;
    if (choice.previous()) return true;
    if (!$('.rtc-people').hidden) {
      if (!meeting.previous()) meeting.dismiss();
      return true;
    }
    if (!panel.hidden) {
      if (paneHistory.length) backPane();
      else showDetails(false, true);
      return true;
    }
    if (movie.visible()) {
      movie.fold();
      return true;
    }
    if (featured) {
      showTile(null);
      return true;
    }
    return false;
  }
  function backPane() {
    const previous = paneHistory.pop();
    if (!previous) return;
    const { pane, button: prior, top } = previous;
    showPane(pane);
    panel.scrollTop = top;
    (prior.disabled ? button('dismiss') : prior).focus({ preventScroll: true });
  }
  shade.onclick = (event) => {
    // WebKit can retarget a grip tap to a nearby clickable backdrop.
    // Dismiss by touch only if the press really began outside the sheet.
    if (!activeSheet || (event.isTrusted && event.detail && !pressedShade)) return;
    if (movie.showing()) movie.hide();
    else if (choice.showing()) choice.hide();
    else if (!panel.hidden) showDetails(false, true);
    else meeting.dismiss();
  };
  host.addEventListener(
    'keydown',
    (e) => {
      if (!activeSheet || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        goBack();
        return;
      }
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
      // WebKit can skip every button in an embedded dialog. Step through
      // the actual visible controls, including disclosure summaries.
      const controls = [
        ...activeSheet.querySelectorAll(
          'button:enabled,input:enabled,summary,a[href],select:enabled,textarea:enabled'
        ),
      ].filter((el) => !el.closest('[inert]') && el.getClientRects().length);
      if (!controls.length) return;
      e.preventDefault();
      const index = controls.indexOf(document.activeElement);
      if (e.shiftKey) controls[index <= 0 ? controls.length - 1 : index - 1].focus();
      else controls[(index + 1) % controls.length].focus();
    },
    { ...events, capture: true }
  );
  trigger.onclick = () => {
    if (active) showDetails(panel.hidden || lastTrigger !== trigger, !panel.hidden);
  };
  button('dismiss').onclick = () => showDetails(false, true);
  button('recover').onclick = () => button('retry').click();
  button('retry').onclick = () => {
    for (const peer of connections.values())
      if (peer.failed) {
        peer.restart(true, true);
      }
    tell(tr('A connection is being retried.'));
    updateState();
    refreshStats();
  };
  const cancelMinimize = callMinimizeGesture(
    host,
    button('shrink'),
    () => active && !activeSheet && !minimized && !button('shrink').hidden,
    events,
    native
  );
  const stage = $('.rtc-stage'),
    screens = $('.rtc-screens'),
    faces = $('.rtc-faces');
  const touchGrid = matchMedia(
    '(pointer: coarse), (max-width: 620px), (max-height: 485px) and (orientation: landscape)'
  );
  function tapGrid() {
    stage.classList.toggle(
      'rtc-tap-grid',
      (native || touchGrid.matches) && (faces.childElementCount > 2 || screens.childElementCount > 0)
    );
  }
  touchGrid.addEventListener('change', tapGrid, events);
  // Embedded browser windows can report a different aspect ratio from the
  // actual video area, especially after rotation or a permission dialog.
  let stageCovered = false;
  const adjustGrid = () => {
    const { width, height } = stage.getBoundingClientRect();
    if (width && height) stage.classList.toggle('rtc-stack', height > width * 1.12);
    // In a tall phone layout the faces may still be beside the movie.
    // Ask for less traffic only when the stage has actually disappeared.
    const covered = host.classList.contains('rtc-watching') && !(width && height);
    if (covered === stageCovered) return;
    stageCovered = covered;
    for (const view of tiles.values()) updateDetail(view);
  };
  const layout = window.ResizeObserver ? new ResizeObserver(adjustGrid) : null;
  if (layout) layout.observe(stage);
  else window.addEventListener('resize', adjustGrid, { signal: hidden.signal });
  const movement = callLayoutMotion(stage);
  const screensView = presentationViewer(stage, glyph, showTile, movement);
  let resetPreview;
  let featured = null;
  function updateDetail(view) {
    if (!view || !active) return;
    const peer = connections.get(view.dataset.peer);
    if (!peer || peer.closed) return;
    const field = view.classList.contains('rtc-casting') ? 'screenDetail' : 'cameraDetail';
    if (!peer[field]) return;
    const video = view.querySelector('video');
    const pip =
      document.pictureInPictureElement === video || video.webkitPresentationMode === 'picture-in-picture';
    const full = view.isConnected && (pip || (view === featured && !stageCovered));
    const covered = !pip && stageCovered && peer.canCover;
    peer.choices[field] ??= coronaDetailWriter((value) => peer.transmit({ [field]: value }));
    peer.choices[field](covered ? 'covered' : full ? 'full' : 'grid');
  }
  function showTile(selected, moveFocus = true) {
    const previous = featured;
    featured = selected;
    if (previous !== selected) {
      movement.before(previous && selected ? 'switch' : selected ? 'enter' : 'exit', selected || previous);
      resetPreview?.();
      silk.refresh();
      updateDetail(previous);
      updateDetail(selected);
      if (active && screen && camera) updateCameraDelivery();
    }
    for (const view of tiles.values()) {
      const enlarged = view === featured;
      view.classList.toggle('rtc-featured', enlarged);
      const covered = !!featured && !enlarged;
      if (covered && !view.inert && view.parentElement === faces && view.dataset.local === 'false')
        resetSpeaker(view);
      view.inert = covered;
      const expand = view.querySelector('.rtc-focus');
      const label = enlarged
        ? tr('Return to grid')
        : (view.parentElement === screens ? tr('Expand screen') : tr('Enlarge video for')) +
          ' ' +
          view.dataset.title;
      if (expand.title === label && expand.getAttribute('aria-pressed') === String(enlarged)) continue;
      expand.title = label;
      expand.setAttribute('aria-label', label);
      expand.setAttribute('aria-pressed', String(enlarged));
      expand.innerHTML = glyph(enlarged ? 'restore' : 'expand');
    }
    screensView.open(featured);
    if (moveFocus && previous !== selected && !activeSheet) {
      const entry = selected || (previous?.isConnected ? previous : screens.firstElementChild);
      entry?.querySelector('.rtc-focus')?.focus({ preventScroll: true });
    }
  }
  host.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || (!featured && !movie.visible())) return;
      event.preventDefault();
      event.stopPropagation();
      if (movie.visible()) movie.fold();
      else showTile(null);
    },
    { signal: hidden.signal }
  );
  const live = (track) => track?.readyState === 'live' && track.enabled;
  const media = () => ({ mic: !!live(audio), camera: !!live(camera), screen: !!live(screen) });
  // A poll normally sleeps on the server for up to 12 seconds. Never let a
  // stalled HTTP request block later ICE messages or leave peer.work pending.
  const timeouts = { poll: 18500, signal: 8000, join: 12000, choice: 20000, watch: 12000 };
  const send = async (action, body = {}, signal) => {
    const payload = { action, peer: session?.peer, key: session?.key, ...body };
    if (!timeouts[action]) return request(payload);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Call request stopped', 'AbortError');
    signal?.addEventListener('abort', cancel, { once: true });
    // Keep an in-flight join alive on close so we can release the returned peer.
    if (action !== 'join') hidden.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeouts[action]);
    try {
      return await request(payload, controller.signal);
    } finally {
      clearTimeout(timer);
      hidden.signal.removeEventListener('abort', cancel);
      signal?.removeEventListener('abort', cancel);
    }
  };
  const activity = togetherSheet(host, setSheet, sheetMotion.beginChange);
  const movie = watchTogether(host, {
    videoRelay: () => session?.videoRelay,
    reshape: sheetMotion.beginChange,
    request: (data, revision, signal) => send('watch', { data, version: revision }, signal),
    driveURL: options.driveURL,
    streamURL: options.streamURL,
    uploadPart: options.uploadPart,
    bridge: options.movieBridge,
    pick: options.watchPick,
    releaseMovie: options.releaseMovie,
    sheet: activity('watch'),
    tell,
    glyph,
    events,
    update: () => choice.refresh(),
  });
  const choice = callChoice(host, {
    movie,
    request: (data, revision) => send('choice', { data, version: revision }),
    reshape: sheetMotion.beginChange,
    sheet: activity('ballot'),
    tell,
    glyph,
    events,
  });
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  function tell(text, sticky = false) {
    if (destroyed) return;
    const message = activeSheet?.querySelector('.rtc-feedback') || $('.rtc-notice');
    message.hidden = !text;
    message.textContent = text;
    clearTimeout(noticeTimer);
    if (!sticky)
      noticeTimer = setTimeout(() => {
        message.hidden = true;
      }, 5500);
  }
  let micTilt;
  function toggle(id, label, enabled) {
    const el = button(id);
    if (!el) return;
    if (el.getAttribute('aria-pressed') === String(enabled) && el.title === label) return;
    if (
      id === 'mic' &&
      el.hasAttribute('aria-pressed') &&
      el.getAttribute('aria-pressed') !== String(enabled)
    ) {
      micTilt?.cancel();
      if (
        host.dataset.modality !== 'keyboard' &&
        !document.hidden &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        micTilt = el.querySelector('svg')?.animate([{ rotate: '-10deg' }, { rotate: '0deg' }], {
          duration: 191,
          easing: 'cubic-bezier(.16,.88,.25,1)',
        });
      }
    }
    el.setAttribute(
      'aria-label',
      id === 'mic' ? tr('Microphone') : id === 'camera' ? tr('Camera') : tr('Share screen')
    );
    el.title = label;
    el.setAttribute('aria-pressed', String(enabled));
  }
  function setButtons() {
    const m = media();
    toggle('mic', m.mic ? tr('Mute microphone') : tr('Turn on microphone'), m.mic);
    toggle('camera', m.camera ? tr('Turn off camera') : tr('Turn on camera'), m.camera);
    toggle('display', m.screen ? tr('Stop sharing') : tr('Share screen'), m.screen);
    $('.rtc-sharing').hidden = !options.screenSource || !m.screen;
    button('flip').hidden = !m.camera || (!native && !matchMedia('(pointer:coarse)').matches);
    options.onCompactState?.({ title: $('.rtc-top strong').textContent, ...m });
  }
  function hasRelay() {
    return !!session?.iceServers?.some((server) => [server.urls].flat().some((url) => /^turns?:/i.test(url)));
  }
  function updateState() {
    if (!session || destroyed) return;
    const failed = [...connections.values()].some((p) => p.failed);
    button('retry').hidden = button('recover').hidden = !failed;
    const livePeers = [...connections.values()].filter((peer) => coronaTransportConnected(peer.pc));
    const connected = livePeers.length;
    if (connected && !clock) {
      const since = Date.now();
      const tick = () => {
        const seconds = Math.floor((Date.now() - since) / 1000);
        const counter = $('time');
        if (counter)
          counter.textContent =
            String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
      };
      tick();
      clock = setInterval(tick, 1000);
    }
    const direct = connected > 0 && livePeers.every((p) => p.route === 'direct');
    const relay = connected > 0 && livePeers.every((p) => p.route === 'TURN');
    const route = $('.rtc-path');
    route.hidden = connected !== peers.length - 1 || (!direct && !relay);
    if (!route.hidden) route.textContent = direct ? tr('Direct link') : tr('Via TURN');
    $('.rtc-direction').textContent = direct
      ? tr('The server connects you. Audio and video go directly between devices.')
      : tr('The server connects you. Each participant can have a different route.');
    let status = clock ? tr('Reconnecting…') : tr('Connecting…');
    if (failed) status = tr('Not connected');
    else if (peers.length === 1)
      status =
        {
          ringing: tr('Ringing…'),
          declined: tr('Call declined'),
          cooldown: tr('Call limit reached. Try again shortly.'),
          missed: tr('No answer'),
        }[session.outgoing] || tr('Waiting for others');
    else if (connected === peers.length - 1) status = tr('Connected ·') + ' ' + peers.length;
    else if (connected) {
      status = tr('Connecting ·') + ' ' + (connected + 1) + (lang === 'ru' ? ' из ' : ' of ') + peers.length;
    }
    const reduced =
      connected > 0 &&
      connected === peers.length - 1 &&
      !saver &&
      !!(camera || screen) &&
      livePeers.some((p) => p.tier > 0 || p.pressure.video?.limited || p.pressure.display?.limited);
    if (reduced) {
      status = tr('Video quality reduced');
      route.hidden = true;
    }
    if ($('.rtc-state').textContent !== status) $('.rtc-state').textContent = status;
    $('.rtc-state').classList.toggle('is-online', connected > 0);
    if (
      connected === peers.length - 1 &&
      [
        tr('No TURN relay. Ask the host to enable it for calls across networks.'),
        tr('Retrying via TURN…'),
        tr('Finding the best route…'),
      ].includes($('.rtc-notice').textContent)
    )
      tell('');
  }
  // A media session can remain connected after iOS changes its audio route.
  // Never open a new microphone here. Only repair the active, enabled track.
  function liveMic(peer) {
    return live(audio) && !audio.muted && peer.sources.audio?.track === audio ? audio : null;
  }
  function ensureAudio(peer) {
    const player = peer.playback;
    if (!player?.srcObject || !active || peer.closed) return;
    const track = player.srcObject.getAudioTracks()[0];
    if (track?.readyState === 'live' && player.paused && button('sound').hidden) play(player);
  }
  function monitorAudio(peer, stats) {
    if (document.hidden || peer.closed || !active || !coronaTransportConnected(peer.pc)) {
      peer.health = null;
      return;
    }
    const mic = liveMic(peer);
    const player = peer.playback;
    const remote = player?.srcObject?.getAudioTracks()[0];
    const speaker = remote?.readyState === 'live' && peers.find((p) => p.id === peer.id)?.mic ? remote : null;
    const state = coronaAudioHealth(peer.health, {
      mic,
      speaker,
      clock: player?.currentTime || 0,
      sent: stats.sent,
      received: stats.received,
    });
    peer.health = state;
    const now = performance.now();
    if (mic && state.sendStalls >= 2 && now >= (peer.nextRebind || 0)) {
      peer.nextRebind = now + 12000;
      queue(peer, async () => {
        if (!active || document.hidden || liveMic(peer) !== mic || !coronaTransportConnected(peer.pc)) return;
        await peer.sources.audio.replaceTrack(null);
        if (active && !peer.closed) await bind(peer);
      });
    }
    if (!speaker || !button('sound').hidden) return;
    if (state.playStalls >= 2 && now >= (peer.nextPlayout || 0)) {
      peer.nextPlayout = now + 8000;
      options.activateAudio?.().catch(() => {});
      player.srcObject = new MediaStream([speaker]);
      play(player);
    } else if (state.receiveStalls >= 4 && now >= (peer.nextAudioRestart || 0)) {
      // The player cannot render missing packets. Recover the transport instead.
      peer.nextAudioRestart = now + 20000;
      peer.restart(true);
    } else ensureAudio(peer);
  }
  function resumePlayback() {
    if (analyzerContext?.state !== 'running') analyzerContext?.resume().catch(() => {});
    for (const peer of connections.values()) {
      peer.health = null;
      ensureAudio(peer);
    }
    for (const view of tiles.values()) {
      const el = view.querySelector('video');
      if (el.srcObject && el.paused) play(el);
    }
  }
  function resumeCall() {
    if (!active || destroyed || document.hidden) return;
    resumePlayback();
    silk.refresh();
    levels();
    for (const peer of connections.values()) {
      if (peer.closed) continue;
      if (coronaTransportConnected(peer.pc)) {
        sample(peer);
        continue;
      }
      if (peer.failed || ['failed', 'disconnected'].includes(peer.pc.iceConnectionState)) {
        peer.nextTry = 0;
        peer.retries = 0;
        peer.restart();
      }
    }
    if (!panel.hidden) refreshDevices();
  }
  function play(el) {
    const result = el.play();
    if (result)
      result.catch((e) => {
        if (!destroyed && el.isConnected && !el.muted && e.name === 'NotAllowedError') {
          button('sound').hidden = false;
          tell(tr('Tap the speaker to hear the call.'));
        }
      });
  }
  let analyzerContext,
    levelTimer,
    lastInputQuery = 0,
    measuredAudio,
    latestLevel;
  // WebKit can pause Web Audio after the audio route changes. While the
  // user is looking at the meter, use the sender's own report as fallback.
  function senderLevel() {
    const now = performance.now();
    const peer = connections.values().next().value;
    if (!peer || !live(audio)) return;
    if (measuredAudio !== audio) {
      latestLevel = undefined;
      measuredAudio = audio;
      lastInputQuery = 0;
    }
    if (now - lastInputQuery > 500 || !lastInputQuery) {
      lastInputQuery = now;
      const current = audio;
      linkMetrics(peer)
        .then((stats) => {
          if (current === audio && !peer.closed && live(audio)) latestLevel = stats.inputLevel;
        })
        .catch(() => {
          latestLevel = undefined;
        });
    }
    return latestLevel;
  }
  const meters = new Map();
  function setVoice(id, value) {
    const target = id === session?.peer ? button('mic') : tiles.get(id);
    if (!target) return;
    const speaking = target.classList.contains('rtc-speaking');
    target.classList.toggle('rtc-speaking', value > (speaking ? 0.055 : 0.09));
    if (id === session?.peer) target.style.setProperty('--level', value.toFixed(2));
    else silk.level(target, value);
  }
  // Inert portraits skip sampling. A later unmute or return to the grid
  // must start with a fresh reading, even if it matches the last one.
  function resetSpeaker(view) {
    const reading = meters.get(view.dataset.peer);
    if (reading) {
      reading.envelope = 0;
      reading.last = undefined;
    }
    view.classList.remove('rtc-speaking');
    silk.reset(view);
  }
  function dropMeter(id) {
    setVoice(id, 0);
    const old = meters.get(id);
    if (!old) return;
    old.node?.disconnect();
    old.analyzer?.disconnect();
    meters.delete(id);
  }
  function meter(id, track, receiver) {
    if (!track || meters.get(id)?.track === track) return;
    dropMeter(id);
    if (receiver) meters.set(id, { track, receiver });
    if (!analyzerContext) return;
    try {
      const node = analyzerContext.createMediaStreamSource(new MediaStream([track]));
      const analyzer = analyzerContext.createAnalyser();
      analyzer.fftSize = 1024;
      node.connect(analyzer);
      meters.set(id, { node, track, receiver, analyzer, buf: new Float32Array(analyzer.fftSize) });
    } catch {}
  }
  let minimized = false;
  // An interrupted Web Audio context can return silence while the peer's
  // audio element keeps playing. Use only that receiver's RTP measurements.
  function receiverLevel(id, meter, now, interrupted) {
    const peer = connections.get(id);
    if (!peer || peer.closed || !live(meter.track)) return 0;
    // Audio levels can still be available directly on the receiver when
    // an analyser returns zeros after changing the system audio route.
    try {
      const source = meter.receiver?.getSynchronizationSources?.()[0];
      if (Number.isFinite(source?.audioLevel) && Math.abs(now - source.timestamp) < 300)
        return source.audioLevel;
    } catch {}
    if (!interrupted) return 0;
    if (!meter.pending && (!meter.queried || now - meter.queried >= 500)) {
      meter.queried = now;
      meter.pending = true;
      linkMetrics(peer)
        .then((stats) => {
          if (peer.closed || meters.get(id) !== meter) return;
          meter.received = stats.outputLevel;
          meter.receivedAt = performance.now();
        })
        .catch(() => {
          meter.received = 0;
        })
        .finally(() => {
          meter.pending = false;
        });
    }
    return now - meter.receivedAt < 850 ? meter.received || 0 : 0;
  }
  function levels() {
    if (minimized || document.hidden || !host.getClientRects().length) return;
    const sampledAt = performance.now();
    const showing = !panel.hidden && selectedPane === 'audio' && live(audio);
    if (live(audio) && !meters.has(session.peer)) {
      const rms = senderLevel();
      if (showing) showLevel(rms);
      setVoice(session.peer, coronaVoiceLevel(rms || 0));
    }
    for (const [id, m] of meters) {
      const view = tiles.get(id);
      if (!view || (view.inert && id !== session.peer)) continue;
      let rms = 0;
      const analyzing = m.analyzer && analyzerContext?.state === 'running';
      if (analyzing) {
        m.analyzer.getFloatTimeDomainData(m.buf);
        rms = coronaVolume(m.buf);
      } else if (id === session.peer) rms = senderLevel() || 0;
      if (id !== session.peer && rms === 0 && !view.classList.contains('rtc-muted'))
        rms = receiverLevel(id, m, sampledAt, !analyzing);
      if (showing && id === session.peer)
        showLevel(rms || (senderLevel() ?? (analyzerContext.state === 'running' ? 0 : null)));
      const volume = view.classList.contains('rtc-muted')
        ? 0
        : coronaVoiceLevel(rms, m.envelope, sampledAt - (m.sampledAt ?? sampledAt - 80));
      m.sampledAt = sampledAt;
      m.envelope = volume;
      const levelText = volume.toFixed(2);
      if (m.last === levelText) continue;
      m.last = levelText;
      setVoice(id, volume);
    }
  }
  let syncingTiles = false;
  let tilesChanged = false;
  function updateLayout() {
    if (destroyed) return;
    if (syncingTiles) {
      tilesChanged = true;
      return;
    }
    tilesChanged = false;
    stage.dataset.shares = screens.childElementCount;
    tapGrid();
    if (stage.dataset.total !== '2' || screens.childElementCount) resetPreview?.();
    faces.style.setProperty('--people', String(Math.max(1, faces.childElementCount)));
    showTile(featured);
  }
  function exitPicture(view) {
    const video = view.querySelector('video');
    if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
    if (video.webkitPresentationMode === 'picture-in-picture')
      try {
        video.webkitSetPresentationMode('inline');
      } catch {}
  }
  function pictureButton(view, video) {
    const pip = document.createElement('button');
    pip.type = 'button';
    pip.className = 'rtc-pip';
    pip.innerHTML = glyph('pip');
    pip.hidden = true;
    pip.title = tr('Picture in Picture');
    pip.setAttribute('aria-label', pip.title);
    const ready = () => {
      pip.hidden = !(
        video.videoWidth &&
        ((document.pictureInPictureEnabled && video.requestPictureInPicture) ||
          video.webkitSupportsPresentationMode?.('picture-in-picture') ||
          options.androidPip)
      );
    };
    for (const event of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged'])
      video.addEventListener(event, () => updateDetail(view));
    video.addEventListener('loadedmetadata', ready);
    video.addEventListener('resize', ready);
    video.addEventListener('playing', ready);
    pip.onclick = async () => {
      try {
        if (options.androidPip) {
          const picture = coronaPictureGeometry(view, video);
          showTile(view);
          await options.androidPip(picture);
          return;
        }
        if (
          document.pictureInPictureElement === video ||
          video.webkitPresentationMode === 'picture-in-picture'
        )
          exitPicture(view);
        else if (document.pictureInPictureEnabled && video.requestPictureInPicture)
          await video.requestPictureInPicture();
        else video.webkitSetPresentationMode('picture-in-picture');
      } catch {
        if (options.androidPip) showTile(null);
        tell(tr('Picture in Picture is unavailable.'));
      }
    };
    view.append(pip);
  }
  function removeTile(key) {
    const view = tiles.get(key);
    if (!view) return;
    const restore = featured === view;
    if (active) movement.before();
    const hadFocus = view.contains(document.activeElement);
    const video = view.querySelector('video');
    // Never hold the last frame of a stopped share for an exit animation.
    exitPicture(view);
    releaseCameraFrame(video);
    video.srcObject = null;
    silk.remove(view);
    view.remove();
    tiles.delete(key);
    if (restore) showTile(null, hadFocus && active);
    if (hadFocus && !activeSheet && active && !stage.contains(document.activeElement))
      button('mic').focus({ preventScroll: true });
    updateLayout();
  }
  function tile(info) {
    const local = info.id === session.peer;
    const status = local ? media() : info;
    const peer = connections.get(info.id);
    // Older clients send the screen in the camera slot. Modern links
    // have a second, silent stream with its own lifetime and focus button.
    const separate = local || peer?.split;
    const presented = separate && status.screen;
    const cameraView = streamTile(info, local, false);
    const hand = cameraView.querySelector('.rtc-raised');
    hand.hidden = !info.raised;
    const legacy = !separate && status.screen;
    const muted = !status.mic;
    const label = cameraView.querySelector('.rtc-label span');
    if (cameraView.classList.contains('rtc-muted') !== muted) {
      label.innerHTML = muted ? glyph('mic', true) : '';
      cameraView.classList.toggle('rtc-muted', muted);
      if (!local) resetSpeaker(cameraView);
    }
    cameraView.classList.toggle('rtc-casting', !!legacy);
    cameraView.classList.toggle('rtc-mirror', local && mirrorChoice.checked);
    if (local) {
      if (audio) meter(info.id, audio);
      else {
        dropMeter(info.id);
        setVoice(info.id, 0);
      }
    }
    connectTile(cameraView, local, local ? camera : peer?.remote, status.camera || legacy);
    // A native full-display capture contains this call. Showing it back
    // to the sender creates an infinite mirror and hides the other people.
    if (presented && !(local && options.screenSource)) {
      const shared = streamTile(info, local, true);
      connectTile(shared, local, local ? screen : peer?.display, true);
    } else removeTile('screen:' + info.id);
  }
  function participantName(info) {
    if (info.user < 0) return tr('Guest') + ' · ' + info.name;
    if (info.id === session.peer) return info.name + ' ' + tr('· You');
    const self = peers.find((item) => item.id === session.peer);
    return self && self.user === info.user ? tr('Your other device') : info.name;
  }
  const silk = voiceSilk(host);
  function streamTile(info, local, display) {
    const key = (display ? 'screen:' : '') + info.id;
    if (tiles.has(key)) return tiles.get(key);
    const view = document.createElement('section');
    view.className = 'rtc-tile' + (display ? ' rtc-casting' : '');
    view.dataset.peer = info.id;
    view.innerHTML =
      '<div class="rtc-portrait"><span></span></div><video autoplay playsinline></video><div class="rtc-label"><b></b><span></span></div><button type="button" class="rtc-focus"></button>';
    const indicator = document.createElement('span');
    indicator.className = 'rtc-raised';
    indicator.hidden = true;
    indicator.setAttribute('aria-label', tr('Hand raised'));
    indicator.innerHTML = glyph('hand');
    view.append(indicator);
    // Only the dedicated audio element may play sound.
    const video = view.querySelector('video');
    video.muted = true;
    if (display) {
      const viewport = document.createElement('div');
      viewport.className = 'rtc-display-frame';
      video.before(viewport);
      viewport.append(video);
      watchPresentationShape(view, video, () => {
        if (
          !featured &&
          screens.childElementCount === 1 &&
          peers.length >= 4 &&
          stage.classList.contains('rtc-stack')
        )
          movement.before();
      });
    } else {
      const ready = () => showCallVideo(view, video);
      video.addEventListener('loadeddata', ready);
      video.addEventListener('playing', ready);
      video.addEventListener('resize', ready);
    }
    view.dataset.local = String(local);
    if (!local) pictureButton(view, view.querySelector('video'));
    else if (!display) resetPreview = movablePreview(view, stage, events);
    const letters = info.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => Array.from(p)[0])
      .join('')
      .toUpperCase();
    const avatar = view.querySelector('.rtc-portrait span');
    avatar.textContent = letters;
    if (!display && !local) silk.add(avatar);
    view.style.setProperty('--tone', String([226, 206, 251, 181, 326, 212][Math.abs(info.user) % 6]));
    const who = participantName(info);
    view.dataset.title = who;
    const caption = view.querySelector('.rtc-label b');
    const sameUser = !local && info.user > 0 && info.user === peers.find((p) => p.id === session.peer)?.user;
    caption.textContent =
      sameUser && info.platform ? (info.platform === 'Browser' ? tr('Browser') : info.platform) : who;
    if (sameUser) caption.title = who;
    if (display) {
      view.querySelector('.rtc-label').insertAdjacentHTML('afterbegin', glyph('display'));
    } else if (local) {
      const short = document.createElement('span');
      short.className = 'rtc-local-name';
      short.textContent = tr('You');
      view.querySelector('.rtc-label').append(short);
    }
    view.querySelector('.rtc-focus').onclick = () => showTile(featured === view ? null : view);
    movement.before();
    tiles.set(key, view);
    if (stageCovered) updateDetail(view);
    (display ? screens : faces).append(view);
    updateLayout();
    return view;
  }
  function connectTile(view, local, input, enabled) {
    const video = view.querySelector('video');
    // Keep the receiver for renegotiation. A hidden camera should not
    // keep the player and decoder busy while its owner has it switched off.
    input = enabled ? (input ?? null) : null;
    const source = local ? (video.srcObject?.getVideoTracks()[0] ?? null) : video.srcObject;
    if (input !== source) {
      releaseCameraFrame(video);
      video.srcObject = !input ? null : local ? new MediaStream([input]) : input;
      if (input && video.srcObject.getVideoTracks().length) play(video);
    } else if (input && video.paused && enabled) play(video);
    const closing = featured === view && !enabled;
    const hadFocus = closing && view.contains(document.activeElement);
    const wasVisible = view.classList.contains('rtc-visible');
    showCallVideo(view, video);
    if (local && !enabled && view.parentElement === faces) resetPreview?.();
    if (wasVisible && !view.classList.contains('rtc-visible') && !local) resetSpeaker(view);
    if (!enabled) exitPicture(view);
    if (closing) {
      showTile(null, false);
      if (hadFocus && !activeSheet) button('mic').focus({ preventScroll: true });
    }
  }
  function release(peer) {
    peer.closed = true;
    peer.transport?.removeEventListener('selectedcandidatepairchange', peer.refreshRoute);
    dropMeter(peer.id);
    clearTimeout(peer.timer);
    peer.health = null;
    clearTimeout(peer.hint);
    clearTimeout(peer.bindRetry);
    peer.pc.onicecandidate =
      peer.pc.ontrack =
      peer.pc.onconnectionstatechange =
      peer.pc.oniceconnectionstatechange =
        null;
    if (peer.playback) {
      peer.playback.pause();
      peer.playback.srcObject = null;
      peer.playback.remove();
    }
    peer.pc.close();
    connections.delete(peer.id);
    removeTile('screen:' + peer.id);
    removeTile(peer.id);
  }
  function slot(peer, transceiver) {
    const kind = transceiver.receiver.track.kind;
    if (kind !== 'video') return kind;
    const video = peer.pc.getTransceivers().filter((t) => t.receiver.track.kind === 'video');
    if (transceiver === video[0]) return 'video';
    return peer.split && transceiver === video[1] ? 'display' : null;
  }
  // The participant with the smaller random ID is the sole offerer. Both
  // directions reserve audio and video before the first answer, avoiding
  // renegotiation collisions when cameras, microphones or screens change.
  function createPeer(other, viaRelay) {
    const pc = new RTCPeerConnection({
      iceServers: session.iceServers || [],
      iceTransportPolicy: viaRelay ? 'relay' : 'all',
      bundlePolicy: 'max-bundle',
    });
    const remote = new MediaStream();
    const peer = {
      pc,
      viaRelay,
      id: other.id,
      remote,
      display: new MediaStream(),
      screenDetail: !!other.screenDetail,
      cameraDetail: !!other.cameraDetail,
      canCover: !!session.watchStream && other.user > 0,
      choices: {},
      configuredVideo: new WeakSet(),
      split: !!other.splitVideo && !!session.peers.find((p) => p.id === session.peer)?.splitVideo,
      sources: {},
      profiles: {},
      pressure: {},
      ice: [],
      leader: session.peer < other.id,
      closed: false,
      work: Promise.resolve(),
      retries: 0,
      nextTry: 0,
    };
    connections.set(other.id, peer);
    pc.ontrack = ({ track, transceiver }) => {
      const role = slot(peer, transceiver);
      if (!role || peer.closed) return;
      // A reserved video transceiver may have no frames until the camera
      // starts. Never let the video element gate audio-only playback.
      if (role === 'audio') {
        const output = peer.playback ?? document.createElement('audio');
        if (!peer.playback) {
          peer.playback = output;
          output.autoplay = true;
          host.append(output);
          if (selected.output)
            output.setSinkId?.(selected.output).catch(() => {
              selected.output = '';
            });
        }
        if (output.srcObject?.getAudioTracks()[0] !== track) output.srcObject = new MediaStream([track]);
        const resume = () => {
          if (peer.closed || destroyed || output.srcObject?.getAudioTracks()[0] !== track) return;
          if (track.readyState === 'ended') {
            output.srcObject = null;
            dropMeter(other.id);
          } else ensureAudio(peer);
        };
        track.onunmute = track.onended = resume;
        meter(other.id, track, transceiver.receiver);
        resume();
        return;
      }
      const stream = role === 'display' ? peer.display : peer.remote;
      for (const old of stream.getTracks())
        if (old.kind === track.kind && old !== track) stream.removeTrack(old);
      if (!stream.getTracks().includes(track)) stream.addTrack(track);
      const sync = () => {
        const info = peers.find((x) => x.id === peer.id);
        if (info && !destroyed && !peer.closed) tile(info);
      };
      track.onunmute = track.onmute = track.onended = sync;
      sync();
    };
    peer.transmit = async (data) => {
      if (!active || peer.closed) return;
      try {
        await send('signal', { to: peer.id, data: { ...data, viaRelay: peer.viaRelay } });
        return true;
      } catch (e) {
        if (!peer.closed && e.code !== 404) tell(tr('A connection is being retried.'));
        return false;
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) peer.transmit({ candidate: candidate.toJSON() });
    };
    // Only the offerer creates a restart offer. A single retry timer covers
    // both ICE and transport events, which may fire for the same outage.
    const connected = () => coronaTransportConnected(pc);
    if (!hasRelay()) {
      peer.hint = setTimeout(() => {
        if (active && !peer.closed && !connected())
          tell(tr('No TURN relay. Ask the host to enable it for calls across networks.'), true);
      }, 7000);
    }
    const schedule = (delay, force = false) => {
      clearTimeout(peer.timer);
      peer.timer = setTimeout(() => peer.restart(force), delay);
    };
    peer.restart = (requested = false, manual = false) => {
      if (peer.closed || !active || peer.restarting || (!requested && connected())) return;
      if (manual) {
        const now = performance.now();
        if (now < (peer.nextManual || 0)) return;
        peer.nextManual = now + 3000;
        peer.nextTry = peer.retries = 0;
        peer.failed = false;
      }
      if (peer.retries >= 3) {
        peer.failed = true;
        updateState();
        tell(tr('A connection failed. Check whether the host has a TURN relay.'), true);
        return;
      }
      const cooldown = peer.nextTry - performance.now();
      if (cooldown > 0) {
        if (!requested) schedule(cooldown);
        return;
      }
      clearTimeout(peer.timer);
      peer.restarting = true;
      peer.retries++;
      peer.nextTry = performance.now() + 3000;
      queue(peer, async () => {
        try {
          if (peer.leader) {
            // A lost initial offer or answer can leave the sender waiting forever.
            if (pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' });
            if (pc.signalingState === 'stable') await offer(peer, true);
          } else await peer.transmit({ restart: true, manual });
        } finally {
          peer.restarting = false;
          if (active && !peer.closed && !connected()) schedule(4000 + peer.retries * 2000);
        }
      });
    };
    schedule(10000);
    peer.refreshRoute = function refreshRoute() {
      if (peer.closed || !active || !connected()) return;
      peer.reading = null;
      resetPresentationHeadroom(peer);
      linkMetrics(peer).catch(() => {});
    };
    peer.connectionChanged = () => {
      if (!active || peer.closed) return;
      if (!connected()) {
        peer.reading = null;
        peer.headroom = null;
      }
      if (connected()) {
        clearTimeout(peer.timer);
        clearTimeout(peer.hint);
        peer.retries = 0;
        peer.failed = false;
        const ice = pc.getSenders()[0]?.transport?.iceTransport;
        if (ice && peer.transport !== ice) {
          peer.transport = ice;
          ice.addEventListener('selectedcandidatepairchange', peer.refreshRoute);
        }
        peer.health = null;
        ensureAudio(peer);
        if (!peer.startedAudio) {
          peer.startedAudio = true;
          options
            .activateAudio?.()
            .then(() => {
              if (active && !peer.closed) resumePlayback();
            })
            .catch(() => {});
        }
        if (!peer.route) linkMetrics(peer).catch(() => {});
        if (
          !Array.from(connections.values()).some((p) => p.failed) &&
          $('.rtc-notice')?.textContent ===
            tr('A connection failed. Check whether the host has a TURN relay.')
        )
          tell('');
        queue(peer, () => tune(peer));
      } else if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
        peer.restart();
      } else if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
        schedule(4000);
      }
      updateState();
    };
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = peer.connectionChanged;
    if (peer.leader) {
      for (const kind of ['audio', 'video'])
        peer.sources[kind] = pc.addTransceiver(kind === 'audio' && live(audio) ? audio : kind, {
          direction: 'sendrecv',
        }).sender;
      if (peer.split) peer.sources.display = pc.addTransceiver('video', { direction: 'sendrecv' }).sender;
      queue(peer, () => offer(peer, false));
    }
    return peer;
  }
  function queue(peer, fn) {
    peer.work = peer.work
      .then(() => (peer.closed ? null : fn()))
      .catch((e) => {
        if (active && !peer.closed) {
          console.warn('Call negotiation', e.name);
          tell(tr('Unable to connect one participant. Try rejoining.'));
        }
      });
    return peer.work;
  }
  let saver = !!navigator.connection?.saveData,
    qualityTimer,
    capturePreset = '';
  button('saver').setAttribute('aria-pressed', String(saver));
  button('saver').querySelector('span').textContent = saver ? tr('Save data') : tr('Auto');
  function cameraTileHeight(peer) {
    if (screen || connections.size < 2) return 0;
    // Do not resize the physical camera when one viewer changes focus.
    // Some devices cannot grow a running track to its original resolution.
    const full = !peer.cameraDetail || peer.cameraExpanded;
    return coronaTileHeight(connections.size, remotePresentations(), full);
  }
  function limits(peer, baseline = false) {
    const tier = baseline ? 0 : peer.tier || 0;
    const plan = coronaVideoPlan(
      connections.size,
      saver ? 2 : tier,
      !!screen,
      peer.split && !!camera,
      saver && tier !== 2
    );
    if (screen && peer.split) {
      const grid =
        peer.screenDetail &&
        !peer.expanded &&
        connections.size >= 2 &&
        peers.some((other) => other.id !== session.peer && other.screen);
      adaptPresentationLink(plan, connections.size, baseline ? 0 : peer.networkTier, {
        grid,
        cameraExpanded: peer.cameraExpanded,
        saver,
        encoderLimited: !baseline && peer.pressure.display?.limited,
      });
      if (!baseline && !tier && !saver) applyPresentationHeadroom(plan, peer.headroom, connections.size);
    }
    if (!screen) plan.video = coronaCameraTarget(plan.video, cameraTileHeight(peer));
    if (!baseline) adaptToEncoders(plan, peer.pressure, !!screen);
    if (!baseline && movie.active()) {
      const single = plan.video === plan.display;
      if (peer.screenCovered) plan.display = coveredVideo(plan.display);
      if (single) plan.video = plan.display;
      else if (peer.cameraCovered) plan.video = coveredVideo(plan.video);
    }
    return plan;
  }
  async function tune(peer) {
    if (!active || peer.closed || peer.pc.signalingState !== 'stable') return;
    // Give speech first claim on the available encoder budget when supported.
    const mic = peer.sources.audio;
    if (mic?.track && peer.voice !== mic && mic.setParameters && mic.getParameters) {
      try {
        const params = mic.getParameters();
        if (params.encodings?.length) {
          for (const row of params.encodings) row.priority = 'high';
          await mic.setParameters(params);
          peer.voice = mic;
        }
      } catch {}
    }
    const plan = limits(peer);
    for (const role of ['video', 'display']) {
      const sender = peer.sources[role];
      if (!sender?.track || !plan[role]) continue;
      await tuneSender(peer, role, sender, plan[role]);
    }
  }
  async function tuneSender(peer, role, sender, plan) {
    const track = sender.track;
    const signature = videoProfileKey(track, plan);
    const prior = peer.profiles[role];
    if (prior?.signature === signature && (prior.complete || performance.now() < prior.retryAfter)) return;
    const applied = await setVideoLimits(sender, plan);
    if (sender.track === track && !peer.closed) {
      peer.profiles[role] = {
        signature,
        complete: !!applied?.complete,
        mode: applied?.mode,
        retryAfter: performance.now() + 15000,
      };
    }
  }
  function updateCameraDelivery() {
    const source = options.cameraSource?.();
    if (!camera || !source?.setCompact) return;
    const capture = coronaCapturePlan(connections.size, saver, !!screen);
    // Send full frames when viewing our own camera, even if everyone
    // else is seeing the thumbnail next to a presentation.
    const compact =
      !!screen &&
      connections.size > 0 &&
      (minimized || featured !== tiles.get(session.peer)) &&
      capture.height.ideal <= 180 &&
      capture.frameRate.ideal <= 12;
    source.setCompact(camera, compact);
  }
  function rebalance() {
    if (!active) return;
    updateCameraDelivery();
    const profile = [saver, !!screen, connections.size, camera?.id].join('/');
    if (camera && capturePreset !== profile) {
      capturePreset = profile;
      const constraints = videoConstraints();
      delete constraints.facingMode;
      const track = camera;
      track
        .applyConstraints?.(constraints)
        .then(() => {
          if (camera === track) for (const peer of connections.values()) queue(peer, () => tune(peer));
        })
        .catch(() => {});
    }
    for (const peer of connections.values()) queue(peer, () => tune(peer));
  }
  function linkMetrics(peer) {
    return readConnectionMetrics(peer, slot, updateState);
  }
  function resetPresentationHeadroom(peer) {
    if (peer.headroom?.active && active && !peer.closed) queue(peer, () => tune(peer));
    peer.headroom = null;
  }
  async function sample(peer) {
    if (peer.sampling || peer.closed || !active || !coronaTransportConnected(peer.pc)) return;
    const track = peer.sources.video?.track,
      display = peer.sources.display?.track;
    peer.sampling = true;
    try {
      const reading = linkMetrics(peer);
      const stats = await reading;
      if (reading !== peer.reading) return;
      monitorAudio(peer, stats);
      if (!track && !display) return;
      // Intentionally low encoder output is not evidence of congestion.
      if (movie.active() && (peer.screenCovered || peer.cameraCovered)) return;
      if (
        !active ||
        peer.closed ||
        peer.sources.video?.track !== track ||
        peer.sources.display?.track !== display ||
        !coronaTransportConnected(peer.pc)
      )
        return;
      const pressureChanged = updateEncoderPressure(peer, stats);
      const current = limits(peer);
      const base = limits(peer, true);
      const networkChanged = coronaQualityStep(peer, stats, base.total, Math.min(current.total, base.total));
      const budgetChanged = updatePresentationHeadroom(
        peer,
        stats,
        base,
        connections.size,
        !!display && display === screen && !saver
      );
      // A shared window can resize or rotate without replacing its track.
      // Refresh per-viewer scaling only when the effective size changed.
      const needsUpdate = ['video', 'display'].some((role) => {
        const track = peer.sources[role]?.track;
        return (
          track &&
          current[role] &&
          videoProfileDue(peer.profiles[role], track, current[role], performance.now())
        );
      });
      if (networkChanged || pressureChanged || budgetChanged || needsUpdate) {
        updateState();
        queue(peer, () => tune(peer));
      }
    } catch {
      resetPresentationHeadroom(peer);
    } finally {
      peer.sampling = false;
    }
  }
  async function bind(peer, attempt = 0) {
    clearTimeout(peer.bindRetry);
    const updates = [];
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = slot(peer, transceiver);
      if (!kind) {
        transceiver.direction = 'inactive';
        continue;
      }
      if (transceiver.direction !== 'sendrecv') transceiver.direction = 'sendrecv';
      if (kind !== 'audio' && !peer.configuredVideo.has(transceiver)) {
        preferVideoCodecs(transceiver, kind);
        peer.configuredVideo.add(transceiver);
      }
      peer.sources[kind] = transceiver.sender;
      const source =
        kind === 'audio' ? audio : kind === 'display' ? screen : peer.split ? camera : screen || camera;
      if (transceiver.sender.track !== source) {
        if (kind === 'display') peer.headroom = null;
        updates.push({ kind, source });
      }
    }
    if (!updates.length || (await coronaReplaceTracks(peer, updates)) || !active || peer.closed) return;
    if (attempt >= 2) {
      tell(tr('Unable to connect one participant. Try rejoining.'));
      return;
    }
    // A retry reads the current tracks on the same connection queue. It
    // must not reattach a screen after the user stopped sharing.
    peer.bindRetry = setTimeout(
      () =>
        queue(peer, async () => {
          await bind(peer, attempt + 1);
          await tune(peer);
        }),
      250 * 2 ** attempt
    );
  }
  async function offer(peer, restart) {
    const pc = peer.pc;
    if (pc.signalingState !== 'stable') return;
    await bind(peer);
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: restart }));
    peer.offerID = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('-');
    await peer.transmit({ description: pc.localDescription.toJSON(), offerID: peer.offerID });
  }
  async function receive(peer, data) {
    const pc = peer.pc;
    // Ignore pending ICE or SDP from the connection we just replaced.
    if (data.viaRelay !== undefined && data.viaRelay !== peer.viaRelay) return;
    if (peer.screenDetail && ['full', 'grid', 'covered'].includes(data.screenDetail)) {
      peer.expanded = data.screenDetail === 'full';
      peer.screenCovered = data.screenDetail === 'covered' && peer.canCover && movie.active();
      await tune(peer);
      return;
    }
    if (peer.cameraDetail && ['full', 'grid', 'covered'].includes(data.cameraDetail)) {
      const expanded = data.cameraDetail === 'full';
      const covered = data.cameraDetail === 'covered' && peer.canCover && movie.active();
      if (peer.cameraExpanded !== expanded || peer.cameraCovered !== covered) {
        peer.cameraExpanded = expanded;
        peer.cameraCovered = covered;
        await tune(peer);
      }
      return;
    }
    if (data.restart) {
      if (peer.leader && (data.manual === true || peer.retries < 3)) peer.restart(true, data.manual === true);
      return;
    }
    if (data.candidate) {
      const fragment = data.candidate.usernameFragment;
      if (
        pc.remoteDescription &&
        (!fragment || pc.remoteDescription.sdp.includes('a=ice-ufrag:' + fragment))
      ) {
        await pc.addIceCandidate(data.candidate);
      } else if (peer.ice.length < 64) peer.ice.push(data.candidate);
      return;
    }
    const desc = data.description;
    if (!desc || desc.type !== (peer.leader ? 'answer' : 'offer')) return;
    if (
      desc.type === 'answer' &&
      (pc.signalingState !== 'have-local-offer' ||
        (data.offerID !== undefined && data.offerID !== peer.offerID))
    )
      return;
    await pc.setRemoteDescription(desc);
    for (const candidate of peer.ice.splice(0)) {
      if (candidate.usernameFragment && !desc.sdp.includes('a=ice-ufrag:' + candidate.usernameFragment))
        continue;
      await pc.addIceCandidate(candidate).catch(() => {});
    }
    if (!peer.leader) {
      await bind(peer);
      await pc.setLocalDescription(await pc.createAnswer());
      await peer.transmit({ description: pc.localDescription.toJSON(), offerID: data.offerID });
    }
    // A restart may keep the selected pair alive without firing another
    // connectionstatechange. A settled SDP exchange can clear the retry UI.
    if (peer.retries && coronaTransportConnected(pc)) peer.connectionChanged();
    else await tune(peer);
  }
  function remotePresentations(roster = peers) {
    return roster.filter((p) => p.id !== session.peer && p.screen).length;
  }
  function reconcileTiles(self) {
    for (const peer of [...connections.values()]) if (!peers.some((p) => p.id === peer.id)) release(peer);
    if (stage.dataset.total !== String(peers.length)) stage.dataset.total = peers.length;
    if (!layout) adjustGrid();
    if (self) tile(self);
    for (const info of peers.filter((p) => p !== self)) {
      // ICE restarts may retain the old selected pair. Recreate both endpoints
      // when a participant selects TURN, keeping the capture tracks alive.
      const viaRelay = !!(
        session.relayOnly ||
        (info.switchRoute && self?.switchRoute && (info.preferRelay || self.preferRelay))
      );
      const prior = connections.get(info.id);
      if (prior && prior.viaRelay !== viaRelay) release(prior);
      if (!connections.has(info.id)) createPeer(info, viaRelay);
      tile(info);
    }
  }
  function syncRoster(data) {
    const changed =
      peers.length !== data.peers.length || remotePresentations() !== remotePresentations(data.peers);
    // Measure before the new roster affects the grid. A delayed echo of
    // our local start or stop must not interrupt its animation.
    if (changed) movement.before();
    version = data.version;
    peers = data.peers;
    session.outgoing = data.outgoing;
    const self = peers.find((info) => info.id === session.peer);
    // Detach stopped streams immediately, but measure the presenter
    // selector just once, after all changes in this poll are known.
    syncingTiles = true;
    try {
      reconcileTiles(self);
    } finally {
      syncingTiles = false;
      if (tilesChanged) updateLayout();
    }
    if (self) {
      const flip = button('flip');
      const local = tiles.get(self.id);
      if (local && flip.parentElement !== local) local.append(flip);
    }
    const other = peers.length === 2 && peers.find((p) => p !== self);
    $('.rtc-top strong').textContent = other ? participantName(other) : options.title?.() || name;
    session.host = data.host;
    meeting.sync(data.host, session.peer);
    movie.sync(data);
    choice.sync(data);
    if (!movie.active()) {
      for (const peer of connections.values()) {
        if (!peer.screenCovered && !peer.cameraCovered) continue;
        peer.screenCovered = peer.cameraCovered = false;
        queue(peer, () => tune(peer));
      }
    }

    updateState();
    setButtons();
    if (changed) rebalance();
  }
  function updateICEServers(result) {
    if (!Array.isArray(result.iceServers) || !result.iceRevision) return;
    session.iceServers = result.iceServers;
    let applied = true;
    for (const peer of connections.values()) {
      try {
        const config = peer.pc.getConfiguration();
        peer.pc.setConfiguration({ ...config, iceServers: session.iceServers });
      } catch {
        applied = false;
      }
    }
    if (applied) session.iceRevision = result.iceRevision;
  }
  async function watch() {
    let failures = 0,
      lastOK = Date.now();
    while (active) {
      try {
        const result = await send('poll', {
          after: serial,
          version,
          iceRevision: session.iceRevision || undefined,
        });
        if (!active) return;
        lastOK = Date.now();
        updateICEServers(result);
        if (failures) tell('');
        failures = 0;
        reportMedia.recover(result.peers);
        if (result.version !== version) syncRoster(result);
        else if (movie.active()) movie.sync(result);
        for (const peer of connections.values())
          for (const choose of Object.values(peer.choices)) choose.recover();
        for (const sig of result.signals || []) {
          if (!active) return;
          if (sig.seq <= serial) continue;
          const peer = connections.get(sig.from);
          if (peer) queue(peer, () => receive(peer, sig.data));
          serial = sig.seq;
        }
      } catch (e) {
        if (!active) return;
        failures++;
        // Keep working peer-to-peer paths during short signaling outages.
        // Match the server lease and always honor an explicit revocation.
        if ([401, 403, 404, 409, 410].includes(e.code) || (failures > 1 && Date.now() - lastOK >= 42000)) {
          leave(tr('Call ended.'));
          return;
        }
        tell(tr('Reconnecting to your server…'), true);
        await delay(Math.min(3500, 350 * failures) + Math.random() * 180);
      }
    }
  }
  // Muted tracks send silence. Keep a disabled track briefly for rapid toggles,
  // and release it immediately on backgrounding, device changes and hangup.
  let parked, parkTimer;
  function releaseParked() {
    clearTimeout(parkTimer);
    parked?.stop();
    parked = null;
  }
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) releaseParked();
    },
    events
  );
  function clearCapture() {
    releaseParked();
    for (const track of [audio, camera, screen])
      if (track) {
        track.onended = null;
        track.stop();
      }
    audio = camera = screen = null;
  }
  function own(track) {
    if (destroyed) {
      track.stop();
      return null;
    }
    track.onended = () => {
      if (track === screen) screen = null;
      if (track === audio) audio = null;
      if (track === camera) camera = null;
      if (active) publish();
    };
    return track;
  }
  const audioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: { ideal: 1 },
  };
  const videoConstraints = () => ({
    ...coronaCapturePlan(connections.size, saver, !!screen),
    facingMode: { ideal: facing },
  });
  const chosenInputs = () => ({
    audio: selected.audio ? { ...audioConstraints, deviceId: { exact: selected.audio } } : audioConstraints,
    video: selected.video
      ? { ...videoConstraints(), deviceId: { exact: selected.video } }
      : videoConstraints(),
  });
  async function userMedia(constraints) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error(tr('Use HTTPS or open Corona on this computer to use media.'));
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      // Some mobile cameras cannot meet the frame-rate cap. Never retry a
      // declined permission or silently replace a device the caller picked.
      if (
        destroyed ||
        error.name !== 'OverconstrainedError' ||
        constraints.video?.deviceId ||
        constraints.audio?.deviceId
      )
        throw error;
      return navigator.mediaDevices.getUserMedia({ audio: !!constraints.audio, video: !!constraints.video });
    }
  }
  async function capture(kind, deviceId = selected[kind]) {
    const source = kind === 'video' && active && !deviceId && options.cameraSource?.();
    if (source) {
      const track = await source.start(facing);
      if (!track) {
        if (!destroyed) throw Error(tr('Device unavailable. Choose another way to join.'));
        return null;
      }
      return own(track);
    }
    const input = await userMedia(
      kind === 'audio'
        ? { audio: deviceId ? { ...audioConstraints, deviceId: { exact: deviceId } } : audioConstraints }
        : { video: deviceId ? { ...videoConstraints(), deviceId: { exact: deviceId } } : videoConstraints() }
    ).catch((error) => {
      if (deviceId && ['OverconstrainedError', 'NotFoundError'].includes(error.name))
        throw Error(tr('Choose another device in call settings.'));
      throw error;
    });
    const track = input.getTracks().find((item) => item.kind === kind && item.readyState === 'live');
    for (const item of input.getTracks()) if (item !== track) item.stop();
    if (!track) throw Error(tr('Device unavailable. Choose another way to join.'));
    try {
      track.contentHint = kind === 'audio' ? 'speech' : '';
    } catch {}
    return own(track);
  }
  function errorText(error, mode) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      if (mode === 'audio' || mode === 'mic')
        return native
          ? tr('Allow microphone access for Corona in Settings.')
          : tr('Allow microphone access in browser and device settings, then try again.');
      if (mode === 'video' || mode === 'camera')
        return tr('Check camera and microphone access. Try Audio only to join without video.');
    }
    if (
      mode === 'video' &&
      ['NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes(error.name)
    )
      return tr('Camera or microphone unavailable. Try Audio only or Listen only.');
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return tr('Access was not granted. Check your camera and microphone settings or listen only.');
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError')
      return tr('Device unavailable. Choose another way to join.');
    return error.message || tr('Unable to open the call.');
  }
  async function joinRoom(payload) {
    try {
      return await send('join', payload);
    } catch (error) {
      // The reply can be lost after the server assigned us a seat. The same
      // device and invitation recover that seat without ringing twice.
      if (destroyed || (error.code && ![502, 503, 504].includes(error.code))) throw error;
      await delay(350);
      if (destroyed) throw error;
      return send('join', payload);
    }
  }
  async function join(mode, invite = options.invite) {
    // Keep an incoming invitation on retries after a permission prompt. A
    // stale answer must never be treated as starting a new call.
    if (invite) options.invite = invite;
    if (active || joining || destroyed) return;
    joining = true;
    $('.rtc-lobby').hidden = true;
    host.setAttribute('aria-busy', 'true');
    meeting.endPreview();
    lobby?.destroy();
    lobby = null;
    $('.rtc-state').textContent = tr('Connecting…');
    try {
      if (options.systemEcho && navigator.audioSession) {
        try {
          navigator.audioSession.type = 'play-and-record';
        } catch {}
      }
      if (!analyzerContext)
        try {
          analyzerContext = new AudioContext();
          analyzerContext.addEventListener(
            'statechange',
            () => {
              if (!active || destroyed || document.hidden || minimized || analyzerContext.state !== 'running')
                return;
              silk.refresh();
              levels();
            },
            events
          );
          analyzerContext.resume().catch(() => {});
        } catch {}
      if (!window.RTCPeerConnection) throw Error(tr('This browser does not support WebRTC.'));
      if (mode === 'video') {
        const input = await userMedia(chosenInputs());
        if (destroyed) {
          for (const track of input.getTracks()) track.stop();
          return;
        }
        if (!input.getAudioTracks().length || !input.getVideoTracks().length) {
          for (const track of input.getTracks()) track.stop();
          throw Error(tr('Device unavailable. Choose another way to join.'));
        }
        audio = own(input.getAudioTracks()[0]);
        camera = own(input.getVideoTracks()[0]);
        syncMirror(camera);
        try {
          audio.contentHint = 'speech';
        } catch {}
      } else if (mode === 'audio') audio = await capture('audio');
      if (destroyed) return;
      session = await joinRoom({
        device,
        platform: callPlatform(navigator.userAgent, navigator.maxTouchPoints),
        invite: invite || undefined,
        switchRoute: true,
        splitVideo: true,
        screenDetail: true,
        cameraDetail: true,
        ...media(),
      });
      if (destroyed) {
        send('leave').catch(() => {});
        return;
      }
      active = true;
      reportMedia = coronaMediaWriter(session, request, hidden.signal, () =>
        tell(tr('Unable to update call status.'))
      );
      button('hand').hidden = button('invite').hidden = !session.ringEnabled;
      $('.rtc-relay').textContent = hasRelay() ? tr('TURN relay configured') : tr('No TURN relay configured');
      trigger.disabled = false;
      $('.rtc-lobby').hidden = true;
      button('shrink').hidden = !options.minimize;
      showDetails(false);
      $('.rtc-why').textContent = session.relayOnly
        ? tr('Relay required')
        : hasRelay()
          ? tr('TURN forwards encrypted media when a direct connection fails.')
          : tr('Your server has no TURN relay. Calls may fail on some networks.');
      $('.rtc-bottom').hidden = false;
      button('sound').hidden = true;
      button('close').hidden = true;
      levelTimer = setInterval(levels, 80);
      let tickNumber = 0;
      qualityTimer = setInterval(() => {
        // The presenter often switches away to show another app. Keep
        // protecting voice for as long as the platform runs our timers.
        if (!active || (document.hidden && !screen)) return;
        tickNumber++;
        for (const peer of connections.values()) {
          if (camera || screen || tickNumber <= 4 || tickNumber % 2 === 0) sample(peer);
        }
      }, 1000);
      syncRoster(session);
      watch();
      host.tabIndex = -1;
      host.focus({ preventScroll: true });
    } catch (error) {
      clearCapture();
      if (destroyed) return;
      if (error.code === 410 && invite) {
        leave(tr('Call ended.'));
        return;
      }
      $('.rtc-lobby').hidden = false;
      $('.rtc-state').textContent = tr('Not connected');
      $('.rtc-lobby p').textContent = errorText(error, mode);
      if (active) leave(tr('Call ended.'));
    } finally {
      joining = false;
      host.removeAttribute('aria-busy');
      if (!destroyed && !active) showRing();
    }
  }
  let reportMedia;
  function publish() {
    if (!active) return;
    // Paint the local state before work on any of the peer queues.
    setButtons();
    updateState();
    if (!panel.hidden) refreshDevices();
    const me = peers.find((info) => info.id === session.peer);
    if (me) tile(me);
    for (const peer of connections.values()) queue(peer, () => bind(peer));
    rebalance();
    reportMedia(media());
  }
  function leave(reason = '', beacon = false) {
    if (destroyed) return;
    destroyed = true;
    lobby?.destroy();
    active = false;
    meeting.destroy();
    movement.destroy();
    screensView.close();
    silk.destroy();
    layout?.disconnect();
    hidden.abort();
    clearInterval(clock);
    clearTimeout(noticeTimer);
    options.screenSource?.stop();
    options.cameraSource?.()?.stop();
    clearCapture();
    clearInterval(levelTimer);
    clearInterval(qualityTimer);
    clearInterval(detailTimer);
    for (const id of meters.keys()) dropMeter(id);
    analyzerContext?.close().catch(() => {});
    if (options.systemEcho && navigator.audioSession)
      try {
        navigator.audioSession.type = 'auto';
      } catch {}
    for (const peer of [...connections.values()]) release(peer);
    if (session) {
      if (beacon && options.onLeave)
        options.onLeave({ action: 'leave', peer: session.peer, key: session.key });
      else send('leave').catch(() => {});
    }
    for (const view of tiles.values()) {
      const video = view.querySelector('video');
      releaseCameraFrame(video);
      video.srcObject = null;
    }
    tiles.clear();
    host.replaceChildren();
    onClose(reason);
  }
  async function action(id) {
    if (id === 'cancel-share') {
      options.screenSource?.stop();
      return;
    }
    if (id === 'preview' && !active && !joining) return meeting.preview();
    if (['listen', 'audio'].includes(id)) {
      await join(id);
      return;
    }
    if (id === 'saver') {
      saver = !saver;
      for (const peer of connections.values()) {
        peer.bad = peer.good = 0;
        peer.headroom = null;
        peer.profiles = {};
      }
      button('saver').setAttribute('aria-pressed', String(saver));
      button('saver').querySelector('span').textContent = saver ? tr('Save data') : tr('Auto');
      updateState();
      rebalance();
      return;
    }
    if (id === 'close' || id === 'leave') {
      leave();
      return;
    }
    if (id === 'shrink' && active) {
      showDetails(false);
      meeting.hideContacts();
      options.minimize?.();
      return;
    }
    if (!active) return;
    if (id === 'hand') return meeting.hand();
    if (id === 'invite') return meeting.contacts();
    if (id === 'sound') {
      button('sound').hidden = true;
      if ($('.rtc-notice').textContent === tr('Tap the speaker to hear the call.')) tell('');
      resumePlayback();
      return;
    }
    if (id === 'mic') {
      if (audio) {
        audio.onended = null;
        audio.enabled = false;
        releaseParked();
        parked = audio;
        audio = null;
        if (document.hidden) releaseParked();
        else parkTimer = setTimeout(releaseParked, 20000);
      } else if (parked?.readyState === 'live' && !parked.muted) {
        clearTimeout(parkTimer);
        audio = own(parked);
        parked = null;
        audio.enabled = true;
      } else {
        releaseParked();
        audio = await capture('audio');
      }
      publish();
      return;
    }
    if (id === 'camera') {
      if (camera) {
        camera.onended = null;
        options.cameraSource?.()?.stop();
        camera.stop();
        camera = null;
      } else camera = await capture('video');
      if (!active) return;
      syncMirror(camera);
    }
    if (id === 'flip')
      await switchLens((camera?.getSettings?.().facingMode || facing) === 'user' ? 'environment' : 'user');
    if (id === 'display') {
      if (screen) {
        screen.onended = null;
        options.screenSource?.stop();
        screen.stop();
        screen = null;
      } else if (options.screenSource) {
        const pending = options.screenSource.start();
        const stop = button('cancel-share');
        stop.hidden = false;
        let track;
        try {
          track = await pending;
        } finally {
          stop.hidden = true;
        }

        if (!track) return;
        screen = own(track);
        if (screen) screen.contentHint = 'detail';
      } else {
        const height = coronaVideoPlan(connections.size, saver ? 2 : 0, true, !!camera, saver).display.height;
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: saver ? 12 : 24, max: saver ? 15 : 30 },
            width: { ideal: Math.round((height * 16) / 9) },
            height: { ideal: height },
          },
          audio: false,
        });
        screen = own(stream.getVideoTracks()[0]);
        if (screen)
          try {
            screen.contentHint = 'detail';
          } catch {}
      }
    }
    publish();
  }
  const meeting = meetingControls(host, {
    events,
    button,
    send,
    tell,
    active: () => active,
    version: () => version,
    origin: () => options.origin?.() || (!native ? location.origin : ''),
    copy: options.copy,
    move: async (target) => {
      if (!live(audio) || heldMic) throw Error(tr('Turn on microphone'));
      const v = version;
      const others = peers.filter((p) => p.id !== target && p.id !== session.peer);
      if (!others.length) others.push({ id: target });
      for (const p of others) {
        const peer = connections.get(p.id);
        if (!peer || !coronaTransportConnected(peer.pc) || peer.sources.audio?.track !== audio)
          throw Error(tr('Connecting…'));
      }
      const mic = audio;
      const moving = await Promise.all(
        others.map(async (p) => {
          const peer = connections.get(p.id);
          const first = coronaAudioSample(await peer.pc.getStats(), 'send');
          for (let i = 0; i < 5; i++) {
            await delay(220);
            if (
              !active ||
              peer.closed ||
              liveMic(peer) !== mic ||
              v !== version ||
              !coronaTransportConnected(peer.pc)
            )
              return false;
            const next = coronaAudioSample(await peer.pc.getStats(), 'send');
            if (coronaProgress(first, next)) return true;
          }
          return false;
        })
      );
      if (
        !moving.every(Boolean) ||
        !active ||
        v !== version ||
        mic !== audio ||
        !live(audio) ||
        audio.muted ||
        heldMic
      )
        throw Error(tr('Connecting…'));
      await send('transfer', { to: target, version: v });
    },
    local: () => peers.find((item) => item.id === session?.peer),
    roster: () => peers,
    openDetails: showDetails,
    hostState: () => session?.host,
    setSheet,
    resizeSheet: sheetMotion.beginChange,
    modal: () => !!activeSheet || minimized,
    checkMedia: () => userMedia(chosenInputs()),
    explain: (error) => errorText(error, 'video'),
    startPreview: (track) => {
      syncMirror(track);
      lobby?.destroy();
      lobby = null;
    },
    restore: () => {
      if (!destroyed && !active && !joining) showRing();
    },
    canRelay: () =>
      hasRelay() &&
      session.ringEnabled !== false &&
      !session.relayOnly &&
      connections.size > 0 &&
      peers.every((p) => p.switchRoute),
    relay: async () => {
      if (!hasRelay() || session.relayOnly) return;
      const preferRelay = !peers.find((p) => p.id === session.peer)?.preferRelay;
      await send('route', { preferRelay });
      tell(preferRelay ? tr('Retrying via TURN…') : tr('Finding the best route…'));
    },
    canTalk: () => !audio && !button('mic').disabled,
    holdMic: async (valid) => {
      releaseParked();
      const track = await capture('audio');
      if (!track) return;
      if (!valid() || audio || !active) {
        track.stop();
        return;
      }
      heldMic = audio = track;
      publish();
      return () => {
        if (heldMic === track) heldMic = null;
        track.stop();
        if (audio === track) {
          audio = null;
          if (active) publish();
        }
      };
    },
  });
  async function handleClick(event) {
    const btn = event.target.closest('button[data-rtc]');
    if (
      !btn ||
      btn.disabled ||
      ['details', 'dismiss', 'retry', 'recover', 'settings'].includes(btn.dataset.rtc)
    )
      return;
    if (btn === button('saver')) pulse(btn.querySelector('span'));
    // Both actions own the same camera. During a flip the old track is
    // already stopped, so a second tap could start another capture.
    const controls = ['camera', 'flip'].includes(btn.dataset.rtc)
      ? [button('camera'), button('flip')]
      : [btn];
    for (const control of controls) control.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const pending = setTimeout(() => {
      if (btn.isConnected) btn.dataset.waiting = '';
    }, 210);
    try {
      await action(btn.dataset.rtc);
    } catch (e) {
      tell(errorText(e, btn.dataset.rtc));
      if (active) publish();
    } finally {
      clearTimeout(pending);
      delete btn.dataset.waiting;
      btn.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
      if (active) setButtons();
    }
  }
  host.addEventListener('click', handleClick, { signal: hidden.signal });
  if (!native) window.addEventListener('pagehide', () => leave('', true), { signal: hidden.signal });
  window.addEventListener('online', resumeCall, events);
  window.addEventListener('pageshow', resumeCall, events);
  return {
    back: goBack,
    endPip: () => showTile(null),
    leave,
    join,
    resume: resumeCall,
    collapse(value) {
      if (value) meeting.stopTalking();
      if (value) movie.fold();
      cancelMinimize();
      resetPreview?.();
      minimized = value;
      if (active && camera && screen) updateCameraDelivery();
      movement.collapse(value);
      silk.collapse(value);
      if (!value && active) levels();
    },
    get active() {
      return active;
    },
    get participants() {
      return peers.length;
    },
  };
}
