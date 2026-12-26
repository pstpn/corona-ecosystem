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

function coronaVoiceLevel(rms, previous = 0) {
  // Let quiet speech open the ring, without lighting it up for digital noise.
  const level = rms > 0.0015 ? Math.min(1, Math.log10(rms / 0.0015) / 1.45) : 0;
  return Math.max(level, previous * 0.64);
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
function coronaLoss(stats) {
  const measurements = [stats.loss, stats.audioLoss].filter(Number.isFinite);
  return measurements.length ? Math.max(...measurements) : undefined;
}

// Require sustained pressure before reducing the camera budget.
function coronaQualityStep(state, metrics, budget, currentBudget = budget) {
  const { rtt, available, limited, cpu } = metrics;
  const loss = Math.max(0, metrics.loss || 0, metrics.audioLoss || 0);
  const known = Number.isFinite(available) && available >= 0;
  const stalled = known && available < currentBudget * 0.56;
  const congested = known && available < currentBudget * 0.82 && limited;
  const poor = loss > 0.075 || rtt > 0.5 || stalled || congested || cpu;
  const observed =
    Number.isFinite(metrics.loss) ||
    Number.isFinite(metrics.audioLoss) ||
    Number.isFinite(rtt) ||
    known ||
    cpu;
  if (!observed) return false;
  // A capped sender may never probe up to the full budget. Use headroom
  // above the current layer and require three clean samples before stepping up.
  const goal = Math.min(budget * 0.9, currentBudget * (state.tier === 2 ? 1.6 : 1.16));
  const recovered = !poor && (loss ?? 0) < 0.025 && (rtt ?? 0) < 0.32 && (!known || available >= goal);
  state.bad = poor ? (state.bad || 0) + 1 : 0;
  state.good = recovered ? (state.good || 0) + 1 : 0;
  const current = state.tier || 0;
  let next = current;
  if (loss > 0.18 || rtt > 1.1 || (known && available < budget * 0.32)) next = 2;
  else if (state.bad >= 2) next = Math.min(2, current + 1);
  else if (state.good >= 3) next = Math.max(0, current - 1);
  if (next === current) return false;
  state.tier = next;
  state.bad = state.good = 0;
  return true;
}
function coronaMetrics(report) {
  const stats = {
    limited: false,
    cpu: false,
    frames: 0,
    route: '',
    sent: coronaAudioSample(report, 'send'),
    received: coronaAudioSample(report, 'receive'),
  };
  for (const r of report.values()) {
    if (r.type === 'media-source' && r.kind === 'audio' && Number.isFinite(r.audioLevel))
      stats.inputLevel = r.audioLevel;
    if (r.type === 'inbound-rtp' && Number.isFinite(r.jitter))
      stats.jitter = Math.max(stats.jitter || 0, r.jitter);
    if (r.type === 'inbound-rtp' && (r.kind || r.mediaType) === 'video' && r.framesPerSecond)
      stats.fps = Math.max(stats.fps || 0, r.framesPerSecond);
    if (r.type === 'transport' && r.selectedCandidatePairId) {
      const pair = report.get(r.selectedCandidatePairId);
      if (!pair) continue;
      const types = [pair.localCandidateId, pair.remoteCandidateId].map(
        (id) => report.get(id)?.candidateType
      );
      // Browsers may redact either candidate. Never promise a direct route
      // unless both ends of the selected pair are known.
      if (types.includes('relay')) stats.route = 'TURN';
      else if (types.every((type) => ['host', 'srflx', 'prflx'].includes(type)) && !stats.route)
        stats.route = 'direct';
      if (Number.isFinite(pair.currentRoundTripTime))
        stats.rtt = Math.max(stats.rtt || 0, pair.currentRoundTripTime);
      if (Number.isFinite(pair.availableOutgoingBitrate))
        stats.available = Math.min(stats.available ?? Infinity, pair.availableOutgoingBitrate);
    }
    if (r.type === 'remote-inbound-rtp' && (r.kind || r.mediaType) === 'audio') {
      if (Number.isFinite(r.fractionLost)) stats.audioLoss = Math.max(stats.audioLoss || 0, r.fractionLost);
      if (Number.isFinite(r.roundTripTime)) stats.rtt = Math.max(stats.rtt || 0, r.roundTripTime);
    }
    if (r.type === 'remote-inbound-rtp' && (r.kind || r.mediaType) === 'video') {
      if (Number.isFinite(r.fractionLost)) stats.loss = Math.max(stats.loss || 0, r.fractionLost);
      if (Number.isFinite(r.roundTripTime)) stats.rtt = Math.max(stats.rtt || 0, r.roundTripTime);
    }
    if (r.type === 'outbound-rtp' && (r.kind || r.mediaType) === 'video' && r.bytesSent > 0) {
      if (r.qualityLimitationReason === 'bandwidth') stats.limited = true;
      if (r.qualityLimitationReason === 'cpu') stats.cpu = true;
      stats.frames += r.framesEncoded || 0;
      if (r.frameHeight) stats.height = Math.max(stats.height || 0, r.frameHeight);
    }
  }
  return stats;
}

function coronaVideoCap(links, saving, sharing, saver) {
  if (sharing) return saving ? 530000 : 1500000;
  if (saving) return saver ? 300000 : 235000;
  if (links > 2) return 540000;
  return links === 2 ? 900000 : 1350000;
}

// Keep the total outbound video budget bounded as participants join.
// A text-heavy display keeps its resolution while the camera becomes a thumbnail.
function coronaVideoPlan(links, tier, sharing, dual, saver) {
  const saving = tier === 2;
  const standard = links > 2 ? 360 : links === 2 ? 540 : 720;
  const cap = coronaVideoCap(links, saving, sharing, saver);
  const perPeerBudget = (saving ? 950000 : 2300000) / Math.max(1, links);
  const total = Math.floor(Math.min(perPeerBudget, cap) * (tier === 1 ? 0.66 : 1));
  const camera = {
    height: [standard, Math.min(standard, 450), 270][tier],
    fps: [links > 2 ? 18 : 24, links > 2 ? 15 : 19, 14][tier],
    bitrate: total,
    preference: tier > 0 ? 'maintain-framerate' : 'maintain-resolution',
  };
  if (!sharing) return { total, video: camera };
  const display = {
    height: links >= 3 ? 720 : [1080, 900, 720][tier],
    fps: links >= 4 ? [12, 9, 6][tier] : [14, 10, 6][tier],
    bitrate: total,
    preference: 'maintain-resolution',
  };
  if (!dual) return { total, video: display, display };
  camera.bitrate = Math.floor(total * 0.25);
  camera.height = camera.bitrate >= 260000 ? 360 : camera.bitrate >= 140000 ? 270 : 180;
  camera.fps = saving ? 10 : links > 2 ? 12 : 16;
  camera.preference = 'maintain-framerate';
  display.bitrate -= camera.bitrate;
  return { total, video: camera, display };
}

// Capture the largest picture any link needs. With five recipients and a
// presentation, scaling the same full camera image five times wastes CPU.
function coronaCapturePlan(links, saving, presenting) {
  const { video } = coronaVideoPlan(links, saving ? 2 : 0, presenting, true, saving);
  return {
    width: { ideal: Math.round((video.height * 16) / 9) },
    height: { ideal: video.height },
    frameRate: { ideal: video.fps, max: presenting || saving ? video.fps + 2 : 30 },
  };
}

// All avatars share the trigonometry table, but each remote track has its
// own envelope. A silent participant keeps the last still frame.
function voiceSilk(host) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const visible = new Set();
  const circle = Array.from({ length: 110 }, (_, i) => {
    const a = (2 * Math.PI * i) / 110;
    return [
      Math.cos(a),
      Math.sin(a),
      Math.sin(2 * a),
      Math.cos(2 * a),
      Math.cos(5 * a),
      Math.sin(5 * a),
      Math.cos(3 * a),
      Math.sin(3 * a),
    ];
  });
  const states = new WeakMap();
  const byTile = new WeakMap();
  let frame = 0,
    last = -Infinity,
    collapsed = false;
  function paint(time) {
    frame = 0;
    if (collapsed || document.hidden || !visible.size || !host.isConnected) return;
    const still = reduced.matches;
    let moving = false;
    const dt = Math.min(0.06, (time - last) / 1000);
    if (!still && dt < 0.032) {
      frame = requestAnimationFrame(paint);
      return;
    }
    last = time;
    for (const canvas of visible) {
      const state = states.get(canvas);
      if (!state) continue;
      if (!state.dirty && (still || state.level === 0)) continue;
      const ctx = state.context;
      if (!ctx) continue;
      state.dirty = false;
      const breath = still ? 0 : state.level;
      if (breath > 0) {
        moving = true;
        state.phase += dt * (0.7 + breath * 1.6);
      }
      const t = state.phase;
      ctx.setTransform(1.5, 0, 0, 1.5, 246, 246);
      ctx.clearRect(-164, -164, 328, 328);
      ctx.strokeStyle = 'rgba(186,193,253,' + (0.13 + breath * 0.16) + ')';
      ctx.lineWidth = 0.8;
      const thirdSin = Math.sin(t) * breath * 11,
        thirdCos = Math.cos(t) * breath * 11;
      for (let i = 0; i < 26; i++) {
        const q = i / 26,
          a = t + q * 3,
          b = q * 5 - t;
        const s = Math.sin(a) * 15,
          c = Math.cos(a) * 15,
          u = Math.sin(b) * 9,
          v = Math.cos(b) * 9;
        ctx.beginPath();
        for (const [x, y, s2, c2, c5, s5, c3, s3] of circle) {
          const radius = 84 + q * 9 + s2 * c + c2 * s + c5 * v - s5 * u + c3 * thirdSin + s3 * thirdCos;
          ctx.lineTo(x * radius, y * radius);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
    if (moving) frame = requestAnimationFrame(paint);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    for (const canvas of visible) {
      const state = states.get(canvas);
      if (state) state.dirty = true;
    }
    last = -Infinity;
    paint(performance.now());
  }
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.target.isConnected) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  reduced.addEventListener('change', refresh);
  return {
    add(avatar) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 492;
      states.set(canvas, { context: canvas.getContext('2d'), level: 0, phase: 0, dirty: true });
      byTile.set(avatar.closest('.rtc-tile'), canvas);
      canvas.className = 'rtc-voice';
      canvas.setAttribute('aria-hidden', 'true');
      avatar.before(canvas);
      watcher.observe(canvas);
    },
    level(view, value) {
      const canvas = byTile.get(view);
      const state = states.get(canvas);
      if (!state) return;
      const level = value > 0.08 ? value : 0;
      if (level === state.level) return;
      state.level = level;
      if (reduced.matches) return;
      state.dirty = true;
      if (!frame && visible.has(canvas) && !collapsed && !document.hidden)
        frame = requestAnimationFrame(paint);
    },
    remove(view) {
      const canvas = view.querySelector('.rtc-voice');
      if (canvas) {
        watcher.unobserve(canvas);
        states.delete(canvas);
        byTile.delete(view);
        visible.delete(canvas);
      }
    },
    collapse(value) {
      collapsed = value;
      refresh();
    },
    destroy() {
      collapsed = true;
      cancelAnimationFrame(frame);
      watcher.disconnect();
      visible.clear();
      reduced.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
    },
  };
}

// The self view only floats in a two-person call. Keep the two top corners
// free for the remote participant's video and picture-in-picture controls.
function movablePreview(view, stage) {
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'rtc-move';
  grip.setAttribute('aria-label', tr('Move my preview'));
  view.querySelector('video').after(grip);
  let drag,
    skipClick = false;
  function dock(left) {
    const start = view.getBoundingClientRect();
    view.style.removeProperty('translate');
    view.classList.toggle('rtc-left', left);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const offset = start.left - view.getBoundingClientRect().left;
      if (offset)
        view.animate([{ translate: offset + 'px' }, { translate: '0px' }], {
          duration: 190,
          easing: 'cubic-bezier(.18,.75,.22,1)',
        });
    }
  }
  grip.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    skipClick = false;
    const rect = view.getBoundingClientRect();
    const area = stage.getBoundingClientRect();
    const min = area.left + 12 - rect.left;
    const max = area.right - 12 - rect.right;
    drag = { id: event.pointerId, x: event.clientX, min, max, offset: 0 };
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (!skipClick && Math.abs(dx) < 6) return;
    skipClick = true;
    drag.offset = Math.min(drag.max, Math.max(drag.min, dx));
    view.style.translate = drag.offset + 'px';
  };
  grip.onpointerup = (event) => {
    if (drag?.id !== event.pointerId) return;
    if (skipClick) dock(drag.offset < (drag.min + drag.max) / 2);
    drag = null;
  };
  grip.onlostpointercapture = () => {
    if (drag) view.style.removeProperty('translate');
    drag = null;
  };
  // A tap or keyboard activation moves the tile without requiring a drag.
  grip.onclick = (event) => {
    if (!skipClick || !event.detail) dock(!view.classList.contains('rtc-left'));
    skipClick = false;
  };
}

function coronaRoom(host, options) {
  const { request, name, onClose, native = false } = options;
  const $ = (selector) => host.querySelector(selector);
  const icons = {
    settings:
      '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
    more: '<path stroke-width="3.3" d="M5 12h.01M12 12h.01M19 12h.01"/>',
    hand: '<path d="M6 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v9a7 7 0 0 1-12 5l-4-6a1.6 1.6 0 0 1 2.5-2L7 15"/>',
    invite: '<path d="M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20a7 7 0 0 1 14 0M19 6v7m-3.5-3.5h7"/>',
    saver: '<path d="M4 20v-3m5 3v-8m5 8V8m5 12V4" stroke-width="2.6"/>',
    mic: '<path d="M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
    camera: '<path d="M3 5h12v14H3zM15 10l6-4v12l-6-4"/>',
    flip: '<path d="M20 6h-4l-2-3h-4L8 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-4 5a4 4 0 1 0 0 4m-3-4h3V8"/>',
    display: '<rect x="2" y="3" width="20" height="15" rx="2"/><path d="M12 14V7m-3 3 3-3 3 3M7 21h10"/>',
    leave: '<path d="M2 14c0-6 20-6 20 0v2l-5 1-1-3a15 15 0 0 0-8 0l-1 3-5-1Z"/>',
    sound: '<path d="M2 10h4l5-5v14l-5-5H2Zm13-1q3 3 0 6m4-9q5 6 0 12"/>',
    close: '<path d="M5 5l14 14m0-14L5 19"/>',
    shrink: '<path d="M5 12h14"/>',
    pip: '<rect x="2" y="4" width="20" height="16" rx="3"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/>',
    expand: '<path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/>',
    restore: '<path d="M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4"/>',
  };
  function glyph(id, off = false) {
    return `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[id]}${off ? '<path class="media-off" d="M3 3l18 18"/>' : ''}</svg>`;
  }
  const control = (id, title) =>
    `<button type="button" class="rtc-button" data-rtc="${id}" title="${title}" aria-label="${title}">${glyph(id)}</button>`;
  host.innerHTML = `    <div class="rtc-top"><div class="rtc-tools">${control('shrink', tr('Minimize call'))}</div><div class="rtc-title"><button type="button" class="rtc-info" disabled data-rtc="details" aria-expanded="false" title="${tr('Connection details')}" aria-label="${tr('Connection details')}"><strong></strong><span class="rtc-summary"><span class="rtc-state" role="status">${tr('Ready to join')}</span><span class="rtc-path" hidden></span><time></time></span></button></div>
      <div class="rtc-tools"><button type="button" data-rtc="recover" hidden>${tr('Retry')}</button>${control('settings', tr('Call settings'))}${control('close', tr('Close call'))}</div>
    </div>
    <div class="rtc-shade" hidden aria-hidden="true"></div>
    <aside class="rtc-details" role="dialog" aria-modal="true" aria-label="${tr('Call settings')}" hidden>
      <header><button type="button" class="rtc-back" data-pane="audio" hidden>${tr('Back')}</button><b>${tr('Call settings')}</b><button type="button" data-pane="more" aria-label="${tr('More actions')}">${glyph('more')}</button><button type="button" data-rtc="dismiss" aria-label="${tr('Close')}">${glyph('close')}</button></header>
      <div data-section="audio">
       <div class="rtc-inputs" data-devices="audio"></div>
       <div class="rtc-reading">
         <div><span>${tr('Input level')}</span><b aria-hidden="true"></b></div>
         <div class="rtc-meter" role="meter" aria-label="${tr('Input level')}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
       </div>
       <label class="rtc-row rtc-mirror-row">${tr('Mirror')}<input type="checkbox" class="rtc-mirror-choice" aria-label="${tr('Mirror my preview')}"><span aria-hidden="true"></span></label>
       <button class="rtc-row" aria-label="${tr('Quality')}" data-rtc="saver" aria-pressed="false">${tr('Quality')}<span>${tr('Auto')}</span></button>
      </div>
      <div data-section="more" hidden>
       <div class="rtc-more">
        <button data-pane="video">${tr('Devices and audio')}</button>
        <button data-pane="network">${tr('Connection')}</button>
       </div>
      </div>
      <div data-section="video" hidden>
       <div class="rtc-inputs" data-devices="video"></div>
       <div class="rtc-voice-options"></div>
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
    </aside>
    <div class="rtc-stage" data-total="0" data-shares="0"><div class="rtc-screens"></div><div class="rtc-faces"></div></div>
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
    </div><aside class="rtc-people" role="dialog" aria-modal="true" aria-label="${tr('Invite to call')}" hidden><header><b>${tr('Invite to call')}</b><button type="button" data-meeting="done" aria-label="${tr('Close')}">${glyph('close')}</button></header><div class="rtc-guests" hidden></div><div class="rtc-contacts"></div><p class="rtc-feedback" role="status" hidden></p></aside>`;
  const button = (id) => $('[data-rtc="' + id + '"]');
  if (native && button('display')) button('display').hidden = true;
  button('shrink').hidden = true;
  host.addEventListener('change', (e) => {
    if (e.target.matches('input[type=checkbox]'))
      pulse(e.target.closest('label')?.querySelector('span') || e.target);
  });
  function pulse(element) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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
    deviceVersion = 0;
  // A device choice never unmutes a participant or opens a camera.
  const selected = { audio: '', video: '', output: '' };
  const settings = button('settings');
  settings.setAttribute('aria-expanded', 'false');
  let selectedPane = 'audio',
    lastTrigger = settings,
    heldMic = null;
  const sections = [...panel.querySelectorAll('[data-pane]')];
  function showPane(key) {
    selectedPane = key;
    deviceVersion++;
    panel.querySelector('.rtc-feedback').hidden = true;
    if (key === 'audio' && analyzerContext?.state !== 'running') analyzerContext?.resume().catch(() => {});
    panel.querySelector('header b').textContent =
      key === 'more'
        ? tr('More actions')
        : key === 'network'
          ? tr('Connection')
          : key === 'video'
            ? tr('Devices and audio')
            : tr('Settings');
    panel.querySelector('[data-pane=more]').hidden = key !== 'audio';
    panel.querySelector('[data-pane=audio]').hidden = !paneHistory.length;
    for (const section of panel.querySelectorAll('[data-section]'))
      section.hidden = section.dataset.section !== key;
    panel.scrollTop = 0;
    clearInterval(detailTimer);
    if (key === 'network') {
      refreshStats();
      detailTimer = setInterval(refreshStats, 2200);
    } else if (key === 'audio' || key === 'video') return refreshDevices();
  }
  for (const choice of sections)
    choice.onclick = () => {
      if (choice.dataset.pane === 'audio') return backPane();
      paneHistory.push({ pane: selectedPane, button: choice });
      showPane(choice.dataset.pane);
      button('dismiss').focus({ preventScroll: true });
    };
  function showDetails(show, focus = false, from = trigger) {
    clearInterval(detailTimer);
    deviceVersion++;
    if (show) {
      meeting.hideContacts();
      lastTrigger = from;
    }
    panel.hidden = !show;
    paneHistory.length = 0;
    setSheet(show ? panel : null);
    for (const entry of [trigger, settings])
      entry.setAttribute('aria-expanded', String(show && entry === from));
    if (!show) {
      if (focus) lastTrigger.focus({ preventScroll: true });
      return;
    }
    showPane(from === trigger ? 'network' : 'audio');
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
  const mirrorPreference = new Map();
  function syncMirror(track) {
    const actual = track?.getSettings?.().facingMode || facing;
    mirrorChoice.checked =
      mirrorPreference.get(actual) ??
      (actual === 'user' && (native || matchMedia('(pointer:coarse)').matches));
    $('.rtc-mirror-row span').textContent = mirrorChoice.checked ? tr('On') : tr('Off');
    host.classList.toggle('rtc-mirror-preview', mirrorChoice.checked);
    tiles.get(session?.peer)?.classList.toggle('rtc-mirror', mirrorChoice.checked);
  }
  syncMirror();
  mirrorChoice.onchange = () => {
    mirrorPreference.set(camera?.getSettings?.().facingMode || facing, mirrorChoice.checked);
    $('.rtc-mirror-row span').textContent = mirrorChoice.checked ? tr('On') : tr('Off');
    host.classList.toggle('rtc-mirror-preview', mirrorChoice.checked);
    tiles.get(session?.peer)?.classList.toggle('rtc-mirror', mirrorChoice.checked);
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
        ? '—'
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
    await publish();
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
  async function refreshDevices() {
    if (panel.hidden || !['audio', 'video'].includes(selectedPane)) return;
    const generation = ++deviceVersion;
    const kind = selectedPane;
    const parent = $('[data-devices="' + kind + '"]');
    const slots = [],
      track = kind === 'audio' ? audio : camera;
    const nativeAudio = native && kind === 'audio' && options.audioDevices;
    let devices = [];
    try {
      if (!nativeAudio || window.CoronaAndroid)
        devices = (await navigator.mediaDevices?.enumerateDevices()) || [];
    } catch {}
    if (panel.hidden || generation !== deviceVersion) return;
    function add(label, entries, value, change) {
      const row = document.createElement('button'),
        text = document.createElement('span');
      const current = Math.max(
        0,
        entries.findIndex((d) => d.deviceId === value)
      );
      row.type = 'button';
      row.className = 'rtc-device rtc-row';
      row.disabled = entries.length <= 1;
      row.dataset.index = String(current);
      text.textContent = entries[current].label;
      row.append(label, text);
      if (entries.length > 2) row.setAttribute('aria-haspopup', 'dialog');
      async function choose(index) {
        if (row.disabled || destroyed) return;
        row.disabled = true;
        try {
          if (index !== current) await change(entries[index].deviceId);
        } catch (e) {
          tell(errorText(e));
        } finally {
          if (!panel.hidden && !destroyed && (selectedPane === kind || selectedPane === 'choice')) {
            if (selectedPane === 'choice') {
              paneHistory.pop();
              await showPane(kind);
            } else await refreshDevices();
            const updated = parent.querySelectorAll('.rtc-device')[slots.indexOf(row)];
            if (updated) {
              updated.focus({ preventScroll: true });
              if (index !== current) pulse(updated.querySelector(':scope > span'));
            }
          }
        }
      }
      row.onclick = () => {
        if (entries.length === 2) return choose(1 - current);
        const choices = $('.rtc-options');
        choices.replaceChildren();
        paneHistory.push({ pane: selectedPane, button: row });
        showPane('choice');
        panel.querySelector('header b').textContent = label;
        for (const [index, entry] of entries.entries()) {
          const option = document.createElement('button');
          option.type = 'button';
          option.className = 'rtc-option';
          option.textContent = entry.label;
          option.setAttribute('aria-pressed', String(index === current));
          if (index === current)
            option.insertAdjacentHTML(
              'beforeend',
              '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4 10-10"/></svg>'
            );
          option.onclick = () => choose(index);
          choices.append(option);
        }
        choices.children[current].focus({ preventScroll: true });
      };
      slots.push(row);
    }
    let routed = false;
    if (nativeAudio && active) {
      try {
        const result = await options.audioDevices();
        if (generation !== deviceVersion) return;
        if (result?.devices?.length) {
          if (result.outputs?.length) {
            add(tr('Microphone'), result.devices, result.selected, (id) => options.audioDevices(id));
            add(tr('Speaker'), result.outputs, result.output, (id) =>
              options.audioDevices(undefined, undefined, id)
            );
          } else {
            const inputs = devices.filter(
              (item) => item.kind === 'audioinput' && item.deviceId && item.label
            );
            if (!inputs.length) inputs.push({ deviceId: '', label: track?.label || tr('System default') });
            add(tr('Microphone'), inputs, track?.getSettings?.().deviceId || selected.audio, (id) =>
              changeInput('audio', id, track)
            );
            add(tr('Speaker'), result.devices, result.selected, (id) => options.audioDevices(id));
          }
          if (Number.isFinite(result.gain)) {
            const row = document.createElement('label'),
              gain = document.createElement('input');
            gain.type = 'range';
            gain.min = '0';
            gain.max = '100';
            gain.step = '1';
            gain.value = String(Math.round(result.gain * 100));
            gain.onchange = async () => {
              try {
                await options.audioDevices(undefined, Number(gain.value) / 100);
              } catch {
                tell(tr('This microphone uses automatic gain.'));
              } finally {
                if (!panel.hidden) refreshDevices();
              }
            };
            row.append(tr('Input gain'), gain);
            slots.push(row);
          }
          routed = true;
        }
      } catch {
        /* Fall back to the WebView's input list. */
      }
    }
    if (!routed) {
      const entries = devices.filter((item) => item.kind === kind + 'input' && item.deviceId && item.label);
      if (!entries.length) entries.push({ label: track?.label || tr('System default'), deviceId: '' });
      else if (
        !entries.some((device) => device.deviceId === 'default' || device.deviceId === '') &&
        entries.length > 1
      )
        entries.unshift({ label: tr('System default'), deviceId: '' });
      add(
        kind === 'audio' ? tr('Microphone') : tr('Camera'),
        entries,
        track?.getSettings?.().deviceId || selected[kind],
        (id) => changeInput(kind, id, track)
      );
      if (kind === 'audio' && typeof HTMLMediaElement.prototype.setSinkId !== 'function')
        add(tr('Speaker'), [{ label: tr('System default'), deviceId: '' }], '', () => {});
      if (kind === 'audio' && typeof HTMLMediaElement.prototype.setSinkId === 'function') {
        const outputs = devices.filter((item) => item.kind === 'audiooutput' && item.deviceId && item.label);
        const first = { label: tr('System default'), deviceId: '' };
        add(
          tr('Speaker'),
          [first, ...outputs.filter((d) => d.deviceId !== 'default')],
          selected.output,
          chooseOutput
        );
      }
    }
    if (generation !== deviceVersion || panel.hidden) return;
    if (kind === 'audio' && slots.length) {
      const reading = $('.rtc-reading');
      slots[0].querySelector('span').before(reading);
      const gain = slots.find((row) => row.querySelector('input[type=range]'));
      if (gain) {
        slots.splice(slots.indexOf(gain), 1);
        $('.rtc-voice-options').querySelector('.rtc-gain')?.remove();
        gain.classList.add('rtc-gain');
        $('.rtc-voice-options').prepend(gain);
      }
    }
    parent.replaceChildren(...slots);
    for (const toggle of preferenceContainer.querySelectorAll('input')) {
      const key = toggle.dataset.processing;
      const actual = audio?.getSettings?.()[key];
      const choices = audio?.getCapabilities?.()[key];
      toggle.checked = typeof actual === 'boolean' ? actual : audioConstraints[key];
      toggle.disabled = Array.isArray(choices) && (!choices.includes(true) || !choices.includes(false));
    }
    showLevel(null);

    $('.rtc-reading').hidden = !live(audio);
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
          if (stats.fps) fields.push('↓ ' + Math.round(stats.fps) + ' ' + tr('fps'));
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
      if (panel.hidden || !active) return;
      const list = $('.rtc-links');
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
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!active || destroyed || document.hidden) return;
      resumeCall();
    },
    events
  );
  navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices, events);
  const shade = $('.rtc-shade');
  let activeSheet = null;
  const paneHistory = [];
  function setSheet(current) {
    activeSheet = current;
    shade.hidden = !current;
    for (const child of host.children) {
      if (child === shade || child.tagName === 'AUDIO') continue;
      child.inert = !!current && child !== current;
    }
  }
  function goBack() {
    if (!$('.rtc-people').hidden) {
      if (!meeting.previous()) meeting.dismiss();
      return true;
    }
    if (!panel.hidden) {
      if (paneHistory.length) backPane();
      else showDetails(false, true);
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
    const { pane, button: prior } = previous;
    Promise.resolve(showPane(pane)).then(() => {
      if (panel.hidden || selectedPane !== pane) return;
      const next = prior?.isConnected
        ? prior
        : panel.querySelector('[data-section="' + pane + '"] .rtc-device');
      (next || button('dismiss')).focus({ preventScroll: true });
    });
  }
  shade.onclick = () => {
    if (!panel.hidden) showDetails(false, true);
    else meeting.dismiss();
  };
  host.addEventListener(
    'keydown',
    (e) => {
      if (!activeSheet) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (activeSheet === panel && selectedPane === 'choice') backPane();
        else shade.click();
        return;
      }
      if (e.key !== 'Tab') return;
      const controls = [...activeSheet.querySelectorAll('button:enabled,input:enabled,summary')].filter(
        (el) => el.getClientRects().length
      );
      if (!controls.length) return;
      const index = controls.indexOf(document.activeElement);
      if (index < 0 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
        e.preventDefault();
        controls[e.shiftKey ? controls.length - 1 : 0].focus();
      }
    },
    { ...events, capture: true }
  );
  // Dismiss by dragging the sheet's handle. Normal scrolling stays native.
  for (const header of host.querySelectorAll('aside header')) {
    let drag;
    header.addEventListener(
      'pointerdown',
      (e) => {
        if (!e.isPrimary || e.target.closest('button') || e.pointerType !== 'touch') return;
        drag = { y: e.clientY, id: e.pointerId };
        header.setPointerCapture(e.pointerId);
      },
      events
    );
    header.addEventListener(
      'pointerup',
      (e) => {
        if (drag?.id === e.pointerId && e.clientY - drag.y > 60) shade.click();
        drag = null;
      },
      events
    );
    header.addEventListener(
      'pointercancel',
      () => {
        drag = null;
      },
      events
    );
  }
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
  let swipe;
  host.addEventListener(
    'pointerdown',
    (e) => {
      swipe =
        e.isPrimary &&
        e.pointerType === 'touch' &&
        !e.target.closest('button,aside,input,select,.rtc-casting')
          ? { id: e.pointerId, x: e.clientX, y: e.clientY }
          : null;
    },
    events
  );
  host.addEventListener(
    'pointerup',
    (e) => {
      if (
        swipe?.id === e.pointerId &&
        active &&
        !button('shrink').hidden &&
        e.clientY - swipe.y > 78 &&
        Math.abs(e.clientX - swipe.x) < 50
      )
        button('shrink').click();
      swipe = null;
    },
    events
  );
  host.addEventListener(
    'pointercancel',
    () => {
      swipe = null;
    },
    events
  );
  const stage = $('.rtc-stage'),
    screens = $('.rtc-screens'),
    faces = $('.rtc-faces');
  // Embedded browser windows can report a different aspect ratio from the
  // actual video area, especially after rotation or a permission dialog.
  const adjustGrid = () => {
    const { width, height } = stage.getBoundingClientRect();
    if (width && height) stage.classList.toggle('rtc-stack', height > width * 1.12);
  };
  const layout = window.ResizeObserver ? new ResizeObserver(adjustGrid) : null;
  if (layout) layout.observe(stage);
  else window.addEventListener('resize', adjustGrid, { signal: hidden.signal });
  let featured = null;
  function showTile(selected) {
    const previous = featured;
    featured = selected;
    if (previous !== selected) {
      for (const tile of [previous, selected]) {
        if (!tile?.classList.contains('rtc-casting')) continue;
        const peer = connections.get(tile.dataset.peer);
        if (peer?.screenDetail && !peer.closed)
          peer.transmit({ screenDetail: tile === selected ? 'full' : 'grid' });
      }
    }
    for (const view of tiles.values()) {
      const enlarged = view === featured;
      view.classList.toggle('rtc-featured', enlarged);
      view.inert = !!featured && !enlarged;
      const expand = view.querySelector('.rtc-focus');
      const label = enlarged
        ? tr('Return to grid')
        : tr('Enlarge video for') + ' ' + view.querySelector('.rtc-label b').textContent;
      expand.title = label;
      expand.setAttribute('aria-label', label);
      expand.setAttribute('aria-pressed', String(enlarged));
      expand.innerHTML = glyph(enlarged ? 'restore' : 'expand');
    }
  }
  host.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !featured) return;
      event.preventDefault();
      event.stopPropagation();
      showTile(null);
    },
    { signal: hidden.signal }
  );
  const live = (track) => track?.readyState === 'live' && track.enabled;
  const media = () => ({ mic: !!live(audio), camera: !!live(camera), screen: !!live(screen) });
  // A poll normally sleeps on the server for up to 12 seconds. Never let a
  // stalled HTTP request block later ICE messages or leave peer.work pending.
  const timeouts = { poll: 18500, signal: 8000, join: 12000 };
  const send = async (action, body = {}) => {
    const payload = { action, peer: session?.peer, key: session?.key, ...body };
    if (!timeouts[action]) return request(payload);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    // Keep an in-flight join alive on close so we can release the returned peer.
    if (action !== 'join') hidden.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeouts[action]);
    try {
      return await request(payload, controller.signal);
    } finally {
      clearTimeout(timer);
      hidden.signal.removeEventListener('abort', cancel);
    }
  };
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
  function toggle(id, label, enabled, slashes = true) {
    const el = button(id);
    if (!el) return;
    if (el.getAttribute('aria-pressed') === String(enabled) && el.title === label) return;
    el.setAttribute(
      'aria-label',
      id === 'mic' ? tr('Microphone') : id === 'camera' ? tr('Camera') : tr('Share screen')
    );
    el.title = label;
    el.setAttribute('aria-pressed', String(enabled));
    el.innerHTML = glyph(id, slashes && !enabled);
  }
  function setButtons() {
    const m = media();
    toggle('mic', m.mic ? tr('Mute microphone') : tr('Turn on microphone'), m.mic);
    toggle('camera', m.camera ? tr('Turn off camera') : tr('Turn on camera'), m.camera);
    toggle('display', m.screen ? tr('Stop sharing') : tr('Share screen'), m.screen, false);
    $('.rtc-sharing').hidden = !options.screenSource || !m.screen;
    button('flip').hidden = !m.camera || (!native && !matchMedia('(pointer:coarse)').matches);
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
      livePeers.some((p) => p.tier > 0);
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
    for (const peer of connections.values()) {
      if (peer.closed || coronaTransportConnected(peer.pc)) continue;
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
    target.style.setProperty('--level', value.toFixed(2));
    target.classList.toggle('rtc-speaking', value > 0.08);
    if (id !== session?.peer) silk.level(target, value);
  }
  function dropMeter(id) {
    setVoice(id, 0);
    const old = meters.get(id);
    if (!old) return;
    old.node.disconnect();
    old.analyzer.disconnect();
    meters.delete(id);
  }
  function meter(id, track) {
    if (!analyzerContext || !track || meters.get(id)?.track === track) return;
    try {
      dropMeter(id);
      const node = analyzerContext.createMediaStreamSource(new MediaStream([track]));
      const analyzer = analyzerContext.createAnalyser();
      analyzer.fftSize = 1024;
      node.connect(analyzer);
      meters.set(id, { node, track, analyzer, buf: new Float32Array(analyzer.fftSize) });
    } catch {}
  }
  function levels() {
    if (document.hidden || !host.getClientRects().length) return;
    const showing = !panel.hidden && selectedPane === 'audio' && live(audio);
    if (live(audio) && !meters.has(session.peer)) {
      const rms = senderLevel();
      if (showing) showLevel(rms);
      setVoice(session.peer, coronaVoiceLevel(rms || 0));
    }
    for (const [id, m] of meters) {
      const view = tiles.get(id);
      if (!view) continue;
      m.analyzer.getFloatTimeDomainData(m.buf);
      const rms =
        analyzerContext.state === 'running'
          ? coronaVolume(m.buf)
          : id === session.peer
            ? senderLevel() || 0
            : 0;
      if (showing && id === session.peer)
        showLevel(rms || (senderLevel() ?? (analyzerContext.state === 'running' ? 0 : null)));
      const volume = view.classList.contains('rtc-muted') ? 0 : coronaVoiceLevel(rms, m.envelope);
      m.envelope = volume;
      const levelText = volume.toFixed(2);
      if (m.last === levelText) continue;
      m.last = levelText;
      setVoice(id, volume);
    }
  }
  function updateLayout() {
    stage.dataset.shares = screens.childElementCount;
    faces.style.setProperty('--people', String(Math.max(1, faces.childElementCount)));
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
    video.addEventListener('loadedmetadata', ready);
    video.addEventListener('resize', ready);
    video.addEventListener('playing', ready);
    pip.onclick = async () => {
      try {
        if (options.androidPip) {
          showTile(view);
          await options.androidPip();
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
    const hadFocus = view.contains(document.activeElement);
    view.querySelector('video').srcObject = null;
    exitPicture(view);
    silk.remove(view);
    view.remove();
    tiles.delete(key);
    if (restore) showTile(null);
    if (hadFocus) button('mic').focus({ preventScroll: true });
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
    view.querySelector('video').muted = true;
    view.dataset.local = String(local);
    if (!local) pictureButton(view, view.querySelector('video'));
    else if (!display) movablePreview(view, stage);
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
    view.querySelector('.rtc-label b').textContent = display ? tr('Screen') + ' · ' + who : who;
    view.querySelector('.rtc-focus').onclick = () => showTile(featured === view ? null : view);
    tiles.set(key, view);
    (display ? screens : faces).append(view);
    updateLayout();
    showTile(featured);
    return view;
  }
  function connectTile(view, local, input, enabled) {
    const video = view.querySelector('video');
    const source = local ? video.srcObject?.getVideoTracks()[0] : video.srcObject;
    if (input !== source) {
      video.srcObject = !input ? null : local ? new MediaStream([input]) : input;
      if (input && video.srcObject.getVideoTracks().length) play(video);
    } else if (input && video.paused && enabled) play(video);
    const track = video.srcObject?.getVideoTracks()[0];
    const visible = enabled && track?.readyState === 'live' && !track.muted;
    view.classList.toggle('rtc-visible', !!visible);
    if (!enabled) exitPicture(view);
    if (featured === view && !enabled) showTile(null);
  }
  function release(peer) {
    peer.closed = true;
    peer.transport?.removeEventListener('selectedcandidatepairchange', peer.refreshRoute);
    dropMeter(peer.id);
    clearTimeout(peer.timer);
    peer.health = null;
    clearTimeout(peer.hint);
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
      split: !!other.splitVideo && !!session.peers.find((p) => p.id === session.peer)?.splitVideo,
      sources: {},
      profiles: {},
      ice: [],
      leader: session.peer < other.id,
      closed: false,
      work: Promise.resolve(),
      retries: 0,
      nextTry: 0,
    };
    connections.set(other.id, peer);
    tile(other);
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
        meter(other.id, track);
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
      } catch (e) {
        if (!peer.closed && e.code !== 404) tell(tr('A connection is being retried.'));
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
      linkMetrics(peer).catch(() => {});
    };
    peer.connectionChanged = () => {
      if (!active || peer.closed) return;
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
  function limits(peer, baseline = false) {
    const tier = baseline ? 0 : peer.tier || 0;
    const plan = coronaVideoPlan(
      connections.size,
      saver ? 2 : tier,
      !!screen,
      peer.split && !!camera,
      saver && tier !== 2
    );
    // Two slides side by side use smaller video streams. A viewer who expands
    // one asks only that presenter for detail, without restarting capture.
    if (
      screen &&
      peer.split &&
      peer.screenDetail &&
      !peer.expanded &&
      connections.size >= 3 &&
      peers.some((other) => other.id !== session.peer && other.screen)
    ) {
      plan.display.height = 540;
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
  async function tuneSender(peer, role, sender, { height, fps, bitrate, preference }) {
    const track = sender.track;
    if (!sender.setParameters || !sender.getParameters) return;
    const input = track.getSettings?.() || {};
    const scale = Math.max(1, Math.min(input.height || height, input.width || height) / height);
    const signature = [track.id, bitrate, fps, scale, preference].join('/');
    if (peer.profiles[role] === signature) return;
    try {
      const current = sender.getParameters();
      if (!current.encodings?.length) return;
      for (const row of current.encodings) {
        row.maxBitrate = bitrate;
        row.maxFramerate = fps;
        row.scaleResolutionDownBy = scale;
      }
      current.degradationPreference = preference;
      await sender.setParameters(current);
      peer.profiles[role] = signature;
    } catch {
      // Some WebViews expose the encodings but reject scaling or frame-rate changes.
      try {
        const params = sender.getParameters();
        if (params.encodings?.length) {
          for (const row of params.encodings) row.maxBitrate = bitrate;
          await sender.setParameters(params);
          peer.profiles[role] = signature;
        }
      } catch {}
    }
  }
  function rebalance() {
    if (!active) return;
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
  // Details and quality control often tick together. Share the measurement,
  // without retaining the raw WebRTC report or any connection addresses.
  function linkMetrics(peer) {
    const now = performance.now();
    if (peer.reading && now - peer.readAt < 450) return peer.reading;
    peer.readAt = now;
    peer.reading = peer.pc
      .getStats()
      .then(coronaMetrics)
      .then((stats) => {
        if (!peer.closed && active && peer.route !== stats.route) {
          peer.route = stats.route;
          updateState();
        }
        return stats;
      });
    return peer.reading;
  }
  async function sample(peer) {
    if (peer.sampling || peer.closed || !active || !coronaTransportConnected(peer.pc)) return;
    const track = peer.sources.video?.track,
      display = peer.sources.display?.track;
    peer.sampling = true;
    try {
      const stats = await linkMetrics(peer);
      monitorAudio(peer, stats);
      if (!track && !display) return;
      if (
        !active ||
        peer.closed ||
        peer.sources.video?.track !== track ||
        peer.sources.display?.track !== display ||
        !coronaTransportConnected(peer.pc)
      )
        return;
      if (coronaQualityStep(peer, stats, limits(peer, true).total, limits(peer).total)) {
        peer.profiles = {};
        updateState();
        queue(peer, () => tune(peer));
      }
    } catch {
    } finally {
      peer.sampling = false;
    }
  }
  async function bind(peer) {
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = slot(peer, transceiver);
      if (!kind) {
        transceiver.direction = 'inactive';
        continue;
      }
      if (transceiver.direction !== 'sendrecv') transceiver.direction = 'sendrecv';
      peer.sources[kind] = transceiver.sender;
      const source =
        kind === 'audio' ? audio : kind === 'display' ? screen : peer.split ? camera : screen || camera;
      if (transceiver.sender.track !== source) {
        await transceiver.sender.replaceTrack(source);
        delete peer.profiles[kind];
      }
    }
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
    if (peer.screenDetail && (data.screenDetail === 'full' || data.screenDetail === 'grid')) {
      peer.expanded = data.screenDetail === 'full';
      await tune(peer);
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
  function syncRoster(data) {
    const previous = peers.length;
    const screensBefore = peers.filter((p) => p.screen).length;
    version = data.version;
    peers = data.peers;
    session.outgoing = data.outgoing;
    for (const peer of [...connections.values()]) if (!peers.some((p) => p.id === peer.id)) release(peer);
    $('.rtc-stage').dataset.total = peers.length;
    if (!layout) adjustGrid();
    const self = peers.find((info) => info.id === session.peer);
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
    if (self) {
      const flip = button('flip');
      const local = tiles.get(self.id);
      if (local && flip.parentElement !== local) local.append(flip);
    }
    const other = peers.length === 2 && peers.find((p) => p !== self);
    $('.rtc-top strong').textContent = other ? participantName(other) : options.title?.() || name;
    session.host = data.host;
    meeting.sync(data.host, session.peer);

    updateState();
    setButtons();
    if (previous !== peers.length || screensBefore !== peers.filter((p) => p.screen).length) rebalance();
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
        if (result.version !== version) syncRoster(result);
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
      if (active) publish().catch(() => tell(tr('Check the input device.')));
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
    );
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
        return tr('Allow microphone access in browser and device settings, then try again.');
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
          analyzerContext.resume().catch(() => {});
        } catch {}
      if (!window.RTCPeerConnection) throw Error(tr('This browser does not support WebRTC.'));
      if (mode === 'video') {
        const input = await userMedia({
          audio: audioConstraints,
          video: videoConstraints(),
        });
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
        platform: /iPhone|iPad/.test(navigator.userAgent)
          ? 'iPhone'
          : /Android/.test(navigator.userAgent)
            ? 'Android'
            : /Macintosh/.test(navigator.userAgent)
              ? 'Mac'
              : /Windows/.test(navigator.userAgent)
                ? 'Windows'
                : 'Browser',
        invite: invite || undefined,
        switchRoute: true,
        splitVideo: true,
        screenDetail: true,
        ...media(),
      });
      if (destroyed) {
        send('leave').catch(() => {});
        return;
      }
      active = true;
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
        if (!active || document.hidden) return;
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
  let lastMedia = Promise.resolve();
  async function publish() {
    if (!active) return;
    const tasks = [...connections.values()].map((peer) => queue(peer, () => bind(peer)));
    setButtons();
    updateState();
    if (!panel.hidden) refreshDevices();
    const me = peers.find((info) => info.id === session.peer);
    if (me) tile(me);
    await Promise.all(tasks);
    rebalance();
    // Serialize roster writes so a slow picker or an ended event cannot
    // restore an older screen flag after the user has stopped presenting.
    lastMedia = lastMedia.catch(() => {}).then(() => (active ? send('media', media()) : undefined));
    await lastMedia;
  }
  function leave(reason = '', beacon = false) {
    if (destroyed) return;
    destroyed = true;
    lobby?.destroy();
    active = false;
    meeting.destroy();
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
      publish().catch(() => {
        if (active) tell(tr('Check the input device.'));
      });
      return;
    }
    if (id === 'camera') {
      if (camera) {
        camera.onended = null;
        options.cameraSource?.()?.stop();
        camera.stop();
        camera = null;
      } else camera = await capture('video');
      syncMirror(camera);
    }
    if (id === 'flip') {
      facing = (camera?.getSettings?.().facingMode || facing) === 'user' ? 'environment' : 'user';
      if (camera) {
        camera.onended = null;
        options.cameraSource?.()?.stop();
        camera.stop();
        camera = null;
      }
      selected.video = '';
      camera = await capture('video');
      syncMirror(camera);
    }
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
            frameRate: { ideal: 12, max: 15 },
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
    await publish();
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
    modal: () => !!activeSheet,
    checkMedia: () =>
      userMedia({
        audio: selected.audio
          ? { ...audioConstraints, deviceId: { exact: selected.audio } }
          : audioConstraints,
        video: selected.video
          ? { ...videoConstraints(), deviceId: { exact: selected.video } }
          : videoConstraints(),
      }),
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
      publish().catch(() => tell(tr('Check the input device.')));
      return () => {
        if (heldMic === track) heldMic = null;
        track.stop();
        if (audio === track) {
          audio = null;
          if (active) publish().catch(() => tell(tr('Check the input device.')));
        }
      };
    },
  });
  host.onclick = async (event) => {
    const btn = event.target.closest('button[data-rtc]');
    if (
      !btn ||
      btn.disabled ||
      ['details', 'dismiss', 'retry', 'recover', 'settings'].includes(btn.dataset.rtc)
    )
      return;
    if (btn === button('saver')) pulse(btn.querySelector('span'));
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const pending = setTimeout(() => {
      if (btn.isConnected) btn.dataset.waiting = '';
    }, 210);
    try {
      await action(btn.dataset.rtc);
    } catch (e) {
      tell(errorText(e, btn.dataset.rtc));
      if (active) await publish().catch(() => {});
    } finally {
      clearTimeout(pending);
      delete btn.dataset.waiting;
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
      if (active) setButtons();
    }
  };
  if (!native) window.addEventListener('pagehide', () => leave('', true), { signal: hidden.signal });
  window.addEventListener('online', resumeCall, events);
  window.addEventListener('pageshow', resumeCall, events);
  return {
    back: goBack,
    endPip: () => showTile(null),
    leave,
    join,
    resume: resumeCall,
    collapse: (value) => silk.collapse(value),
    get active() {
      return active;
    },
    get participants() {
      return peers.length;
    },
  };
}
