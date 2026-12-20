// Shared by the browser and the two native call views. No media starts on page load.
'use strict';

// ICE can finish while DTLS is still negotiating. Only use ICE as the
// readiness signal on WebViews that lack the aggregate connection state.
function coronaTransportConnected({ connectionState, iceConnectionState }) {
  if (['failed', 'disconnected', 'closed'].includes(iceConnectionState)) return false;
  if (connectionState != null) return connectionState === 'connected';
  return iceConnectionState === 'connected' || iceConnectionState === 'completed';
}

// RTCPeerConnection reports encoder limits even when the path is healthy.
// Require measured pressure before reducing the browser's own rate target further.
function coronaQualityStep(state, metrics, budget, currentBudget = budget) {
  const { rtt, available, limited, cpu } = metrics;
  const loss = Math.max(0, metrics.loss || 0, metrics.audioLoss || 0);
  const known = Number.isFinite(available) && available > 0;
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
  const stats = { limited: false, cpu: false, frames: 0, route: '' };
  for (const r of report.values()) {
    if (r.type === 'inbound-rtp' && Number.isFinite(r.jitter))
      stats.jitter = Math.max(stats.jitter || 0, r.jitter);
    if (r.type === 'inbound-rtp' && (r.kind || r.mediaType) === 'video' && r.framesPerSecond)
      stats.fps = Math.max(stats.fps || 0, r.framesPerSecond);
    if (r.type === 'transport' && r.selectedCandidatePairId) {
      const pair = report.get(r.selectedCandidatePairId);
      if (!pair) continue;
      stats.route = [pair.localCandidateId, pair.remoteCandidateId].some(
        (id) => report.get(id)?.candidateType === 'relay'
      )
        ? 'TURN'
        : 'direct';
      if (Number.isFinite(pair.currentRoundTripTime)) stats.rtt = pair.currentRoundTripTime;
      if (Number.isFinite(pair.availableOutgoingBitrate)) stats.available = pair.availableOutgoingBitrate;
    }
    if (r.type === 'remote-inbound-rtp' && (r.kind || r.mediaType) === 'audio') {
      if (Number.isFinite(r.fractionLost)) stats.audioLoss = Math.max(0, r.fractionLost);
      if (Number.isFinite(r.roundTripTime) && stats.rtt == null) stats.rtt = r.roundTripTime;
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

function coronaRoom(host, options) {
  const { request, name, onClose, native = false } = options;
  const $ = (selector) => host.querySelector(selector);
  const icons = {
    hand: '<path d="M6 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v9a7 7 0 0 1-12 5l-4-6a1.6 1.6 0 0 1 2.5-2L7 15"/>',
    invite: '<circle cx="9" cy="7" r="4"/><path d="M2 21a7 7 0 0 1 14 0M19 8v8m-4-4h8"/>',
    saver: '<path d="M4 20v-3m5 3v-8m5 8V8m5 12V4" stroke-width="2.6"/>',
    mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
    camera: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4Z"/>',
    flip: '<path d="M20 6h-4l-2-3h-4L8 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-4 5a4 4 0 1 0 0 4m-3-4h3V8"/>',
    display: '<rect x="2" y="3" width="20" height="15" rx="2"/><path d="M12 14V7m-3 3 3-3 3 3M7 21h10"/>',
    leave:
      '<path d="M2 14c0-6 20-6 20 0v2a1 1 0 0 1-1 1l-4-1c-1 0-1-2-1-3a15 15 0 0 0-8 0c0 1 0 3-1 3l-4 1a1 1 0 0 1-1-1Z" fill="currentColor"/>',
    sound: '<path d="M2 10h4l5-5v14l-5-5H2Zm13-1q3 3 0 6m4-9q5 6 0 12"/>',
    close: '<path d="M5 5l14 14m0-14L5 19"/>',
    shrink: '<path d="M4 13h7V6m9 12H4"/>',
    expand: '<path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/>',
    restore: '<path d="M4 10h6V4m4 0v6h6m0 4h-6v6m-4 0v-6H4"/>',
  };
  function glyph(id, off = false) {
    return `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[id]}${off ? '<path class="media-off" d="M3 3l18 18"/>' : ''}</svg>`;
  }
  const control = (id, title) =>
    `<button type="button" class="rtc-button" data-rtc="${id}" title="${title}" aria-label="${title}">${glyph(id)}</button>`;
  host.innerHTML = `    <div class="rtc-top"><div><button type="button" class="rtc-info" disabled data-rtc="details" aria-expanded="false" title="${tr('Call details')}" aria-label="${tr('Call details')}"><strong></strong><span class="rtc-state" role="status">${tr('Ready to join')}</span></button></div><div class="rtc-tools"><time></time>${control('saver', tr('Data saver'))}${native ? '' : control('shrink', tr('Minimize call'))}${control('close', tr('Close call'))}</div></div>
    <aside class="rtc-details" aria-label="${tr('Call details')}" hidden>
      <header><b>${tr('Call details')}</b><button type="button" data-rtc="dismiss" aria-label="${tr('Close')}">${glyph('close')}</button></header>
      <div class="rtc-inputs"></div><p class="rtc-alone">${tr('Waiting for others')}</p>
      <ul class="rtc-links"></ul>
      <p class="rtc-relay"></p>
      <button type="button" data-meeting="route" hidden>${tr('Retry via TURN')}</button>
      <button type="button" data-rtc="retry" hidden>${tr('Reconnect')}</button>
    </aside>
    <div class="rtc-stage" data-total="0" data-shares="0"><div class="rtc-screens"></div><div class="rtc-faces"></div></div>
    <div class="rtc-lobby"><div class="rtc-orb" aria-hidden="true"></div>
      <div class="rtc-preview" hidden><video autoplay playsinline muted></video><meter aria-label="${tr('Microphone')}" max="1"></meter></div>
      <h2>${tr('Join the conversation')}</h2><p></p><div class="rtc-start">
      <button data-rtc="audio">${glyph('mic')} ${tr('Audio only')}</button>
      <button data-rtc="video">${glyph('camera')} ${tr('With video')}</button></div>
      <button class="rtc-listen" data-rtc="listen">${tr('Listen only')}</button>
      <button type="button" data-rtc="preview">${tr('Check camera and mic')}</button>
    </div>
    <div class="rtc-notice" role="status" hidden></div>
    <div class="rtc-bottom" hidden>
      ${control('mic', tr('Mute microphone'))}${control('camera', tr('Turn on camera'))}${control('flip', tr('Switch camera'))}
      ${native || !navigator.mediaDevices?.getDisplayMedia ? '' : control('display', tr('Share screen'))}
      ${control('hand', tr('Raise hand'))}${control('invite', tr('Invite to call'))}
      ${control('sound', tr('Enable playback'))}${control('leave', tr('End call'))}
    </div><aside class="rtc-people" hidden><header><b>${tr('Invite to call')}</b><button type="button" data-meeting="done" aria-label="${tr('Close')}">${glyph('close')}</button></header><div class="rtc-contacts"></div></aside>`;
  const button = (id) => $('[data-rtc="' + id + '"]');
  if (!native) button('shrink').hidden = true;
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
  function showDetails(show, focus = false) {
    if (show) meeting.hideContacts();
    clearInterval(detailTimer);
    panel.hidden = !show;
    trigger.setAttribute('aria-expanded', String(show));
    if (!show) {
      if (focus) trigger.focus({ preventScroll: true });
      return;
    }
    refreshDevices();
    refreshStats();
    detailTimer = setInterval(refreshStats, 2200);
    button('dismiss').focus({ preventScroll: true });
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
          const loss = stats.loss ?? stats.audioLoss;
          if (Number.isFinite(loss))
            fields.push(
              tr('Loss') + ' ' + (loss * 100).toLocaleString(lang, { maximumFractionDigits: 1 }) + '%'
            );
          if (stats.height && (peer.sources.video?.track || peer.sources.display?.track))
            fields.push('↑ ' + stats.height + 'p');
          metrics.textContent = fields.join(' · ');
          row.append(name, route);
          if (fields.length) row.append(metrics);
          return row;
        })
      );
      if (panel.hidden || !active) return;
      const list = $('.rtc-links');
      list.replaceChildren(...rows.filter(Boolean));
      $('.rtc-alone').hidden = !!list.childElementCount;
    } finally {
      querying = false;
    }
  }
  // Inspect device labels only after joining with media. Selecting a different
  // input keeps the current track live until its replacement is available.
  async function refreshDevices() {
    if (panel.hidden || !active || !navigator.mediaDevices?.enumerateDevices) return;
    const version = ++deviceVersion;
    const parent = $('.rtc-inputs');
    if (!audio && !camera) {
      parent.replaceChildren();
      return;
    }
    let devices;
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      return;
    }
    if (panel.hidden || !active || version !== deviceVersion) return;
    parent.replaceChildren();
    for (const [kind, track, title] of [
      ['audio', audio, tr('Microphone')],
      ['video', camera, tr('Camera')],
    ]) {
      if (!live(track)) continue;
      const available = devices.filter((item) => item.kind === kind + 'input' && item.deviceId && item.label);
      if (available.length < 2) continue;
      const label = document.createElement('label'),
        select = document.createElement('select');
      for (const device of available) select.add(new Option(device.label, device.deviceId));
      select.value = track.getSettings?.().deviceId || '';
      if (!select.value) select.prepend(new Option(track.label || title, '', true, true));
      select.onchange = async () => {
        if (!select.value || !active) return;
        select.disabled = true;
        try {
          const next = await capture(kind, select.value);
          if (!next) return;
          if (!active || track !== (kind === 'audio' ? audio : camera)) {
            next.stop();
            return;
          }
          if (kind === 'audio') audio = next;
          else camera = next;
          track.onended = null;
          track.stop();
          await publish();
        } catch (error) {
          tell(errorText(error));
        } finally {
          if (active) refreshDevices();
        }
      };
      label.append(title, select);
      parent.append(label);
    }
  }
  const events = { signal: hidden.signal };
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!active || destroyed || document.hidden) return;
      resumePlayback();
    },
    events
  );
  navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices, events);
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target))
        showDetails(false);
    },
    events
  );
  host.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !panel.hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showDetails(false, true);
      }
    },
    { ...events, capture: true }
  );
  trigger.onclick = () => {
    if (active) showDetails(panel.hidden, !panel.hidden);
  };
  button('dismiss').onclick = () => showDetails(false, true);
  button('retry').onclick = () => {
    for (const peer of connections.values())
      if (peer.failed) {
        peer.retries = 0;
        peer.failed = false;
        peer.nextTry = 0;
        peer.restart();
      }
    tell(tr('A connection is being retried.'));
    updateState();
    refreshStats();
  };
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
  const send = (action, body = {}) => request({ action, peer: session?.peer, key: session?.key, ...body });
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  function tell(text, sticky = false) {
    if (destroyed) return;
    const message = $('.rtc-notice');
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
    el.setAttribute('aria-label', label);
    el.title = label;
    el.setAttribute('aria-pressed', String(enabled));
    el.innerHTML = glyph(id, slashes && !enabled);
  }
  function setButtons() {
    const m = media();
    toggle('mic', m.mic ? tr('Mute microphone') : tr('Turn on microphone'), m.mic);
    toggle('camera', m.camera ? tr('Turn off camera') : tr('Turn on camera'), m.camera);
    toggle('display', m.screen ? tr('Stop sharing') : tr('Share screen'), m.screen, false);
    button('flip').hidden = !m.camera || (!native && !matchMedia('(pointer:coarse)').matches);
  }
  function hasRelay() {
    return !!session?.iceServers?.some((server) => [server.urls].flat().some((url) => /^turns?:/i.test(url)));
  }
  function updateState() {
    if (!session || destroyed) return;
    const failed = [...connections.values()].some((p) => p.failed);
    button('retry').hidden = !failed;
    const connected = [...connections.values()].filter((peer) => coronaTransportConnected(peer.pc)).length;
    let status = tr('Connecting…');
    if (failed) status = tr('Reconnect');
    else if (peers.length === 1)
      status =
        { ringing: tr('Ringing…'), declined: tr('Call declined'), missed: tr('No answer') }[
          session.outgoing
        ] || tr('Waiting for others');
    else if (connected === peers.length - 1) status = tr('Connected ·') + ' ' + peers.length;
    else if (connected) {
      status = tr('Connecting ·') + ' ' + (connected + 1) + (lang === 'ru' ? ' из ' : ' of ') + peers.length;
    }
    if ($('.rtc-state').textContent !== status) $('.rtc-state').textContent = status;
    $('.rtc-state').classList.toggle('is-online', connected > 0);
    if (
      connected === peers.length - 1 &&
      $('.rtc-notice').textContent ===
        tr('No TURN relay. Ask the host to enable it for calls across networks.')
    )
      tell('');
  }
  function resumePlayback() {
    if (analyzerContext?.state !== 'running') analyzerContext?.resume().catch(() => {});
    for (const view of tiles.values()) {
      const el = view.querySelector('video');
      if (el.srcObject && el.paused) play(el);
    }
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
  let analyzerContext, levelTimer;
  const meters = new Map();
  function dropMeter(id) {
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
      analyzer.fftSize = 256;
      node.connect(analyzer);
      meters.set(id, { node, track, analyzer, buf: new Uint8Array(analyzer.fftSize) });
    } catch {}
  }
  function levels() {
    if (document.hidden || !host.getClientRects().length) return;
    for (const [id, m] of meters) {
      const view = tiles.get(id);
      if (!view) continue;
      m.analyzer.getByteTimeDomainData(m.buf);
      let power = 0;
      for (const value of m.buf) power += (value - 128) ** 2;
      const level = Math.min(1, Math.sqrt(power / m.buf.length) / 26);
      const volume = view.classList.contains('rtc-muted') ? 0 : level;
      const levelText = volume.toFixed(2);
      if (m.last === levelText) continue;
      m.last = levelText;
      view.style.setProperty('--level', levelText);
      view.classList.toggle('rtc-speaking', volume > 0.13);
    }
  }
  function updateLayout() {
    stage.dataset.shares = screens.childElementCount;
    faces.style.setProperty('--people', String(Math.max(1, faces.childElementCount)));
  }
  function removeTile(key) {
    const view = tiles.get(key);
    if (!view) return;
    const restore = featured === view;
    const hadFocus = view.contains(document.activeElement);
    view.querySelector('video').srcObject = null;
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
    cameraView.classList.toggle('rtc-mirror', local && facing === 'user');
    if (local) {
      if (audio) meter(info.id, audio);
      else {
        dropMeter(info.id);
        cameraView.style.setProperty('--level', 0);
        cameraView.classList.remove('rtc-speaking');
      }
    }
    connectTile(cameraView, local, local ? camera : peer?.remote, status.camera || legacy);
    if (presented) {
      const shared = streamTile(info, local, true);
      connectTile(shared, local, local ? screen : peer?.display, true);
    } else removeTile('screen:' + info.id);
  }
  function participantName(info) {
    if (info.id === session.peer) return info.name + ' ' + tr('· You');
    const self = peers.find((item) => item.id === session.peer);
    return self && self.user === info.user ? tr('Your other device') : info.name;
  }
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
    view.querySelector('video').muted = local || display;
    const letters = info.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => Array.from(p)[0])
      .join('')
      .toUpperCase();
    view.querySelector('.rtc-portrait span').textContent = letters;
    view.style.setProperty('--shift', String((info.user * 68) % 310) + 'deg');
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
      if (input) play(video);
    } else if (input && video.paused && (enabled || !video.muted)) play(video);
    const track = video.srcObject?.getVideoTracks()[0];
    const visible = enabled && track?.readyState === 'live' && !track.muted;
    view.classList.toggle('rtc-visible', !!visible);
    if (featured === view && !enabled) showTile(null);
  }
  function release(peer) {
    peer.closed = true;
    dropMeter(peer.id);
    clearTimeout(peer.timer);
    clearTimeout(peer.hint);
    peer.pc.onicecandidate =
      peer.pc.ontrack =
      peer.pc.onconnectionstatechange =
      peer.pc.oniceconnectionstatechange =
        null;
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
      const stream = role === 'display' ? peer.display : peer.remote;
      for (const old of stream.getTracks())
        if (old.kind === track.kind && old !== track) stream.removeTrack(old);
      if (!stream.getTracks().includes(track)) stream.addTrack(track);
      if (role === 'audio') meter(other.id, track);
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
    peer.restart = (requested = false) => {
      if (peer.closed || !active || peer.restarting || (!requested && connected())) return;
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
          } else await peer.transmit({ restart: true });
        } finally {
          peer.restarting = false;
          if (active && !peer.closed && !connected()) schedule(4000 + peer.retries * 2000);
        }
      });
    };
    schedule(10000);
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
      if (!active || peer.closed) return;
      if (connected()) {
        clearTimeout(peer.timer);
        clearTimeout(peer.hint);
        peer.retries = 0;
        peer.failed = false;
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
    if (peer.leader) {
      for (const kind of ['audio', 'video'])
        peer.sources[kind] = pc.addTransceiver(kind, { direction: 'sendrecv' }).sender;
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
  function limits(peer, baseline = false) {
    const tier = baseline ? 0 : saver ? 2 : peer.tier || 0;
    const plan = coronaVideoPlan(connections.size, tier, !!screen, peer.split && !!camera, saver);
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
    peer.reading = peer.pc.getStats().then(coronaMetrics);
    return peer.reading;
  }
  async function sample(peer) {
    if (peer.sampling || peer.closed || !active || saver) return;
    const track = peer.sources.video?.track,
      display = peer.sources.display?.track;
    if (!track && !display) return;
    peer.sampling = true;
    try {
      const stats = await linkMetrics(peer);
      if (
        !active ||
        saver ||
        peer.closed ||
        peer.sources.video?.track !== track ||
        peer.sources.display?.track !== display ||
        !stats.frames
      )
        return;
      if (coronaQualityStep(peer, stats, limits(peer, true).total, limits(peer).total)) {
        peer.profiles = {};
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
    await peer.transmit({ description: pc.localDescription.toJSON() });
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
      if (peer.leader && peer.retries < 3) peer.restart(true);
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
    if (desc.type === 'answer' && pc.signalingState !== 'have-local-offer') return;
    await pc.setRemoteDescription(desc);
    for (const candidate of peer.ice.splice(0)) {
      if (candidate.usernameFragment && !desc.sdp.includes('a=ice-ufrag:' + candidate.usernameFragment))
        continue;
      await pc.addIceCandidate(candidate).catch(() => {});
    }
    if (!peer.leader) {
      await bind(peer);
      await pc.setLocalDescription(await pc.createAnswer());
      await peer.transmit({ description: pc.localDescription.toJSON() });
    }
    await tune(peer);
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
    meeting.sync();
    updateState();
    setButtons();
    if (previous !== peers.length || screensBefore !== peers.filter((p) => p.screen).length) rebalance();
  }
  async function watch() {
    let failures = 0;
    while (active) {
      try {
        const result = await send('poll', { after: serial, version });
        if (!active) return;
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
        if ([401, 403, 404, 409, 410].includes(e.code) || ++failures > 10) {
          leave(tr('Call ended.'));
          return;
        }
        tell(tr('Reconnecting to your server…'), true);
        await delay(Math.min(5000, 600 * failures));
      }
    }
  }
  function clearCapture() {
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
  async function capture(kind, deviceId) {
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
  async function join(mode, invite = options.invite) {
    // Keep an incoming invitation on retries after a permission prompt. A
    // stale answer must never be treated as starting a new call.
    if (invite) options.invite = invite;
    if (active || joining || destroyed) return;
    joining = true;
    meeting.endPreview();
    lobby?.destroy();
    lobby = null;
    $('.rtc-state').textContent = tr('Connecting…');
    try {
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
        try {
          audio.contentHint = 'speech';
        } catch {}
      } else if (mode === 'audio') audio = await capture('audio');
      if (destroyed) return;
      session = await send('join', {
        device,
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
      if (!native) button('shrink').hidden = false;
      $('.rtc-bottom').hidden = false;
      button('sound').hidden = true;
      button('close').hidden = true;
      const since = Date.now();
      const tick = () => {
        const t = Math.floor((Date.now() - since) / 1000);
        $('time').textContent =
          String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
      };
      tick();
      clock = setInterval(tick, 1000);
      levelTimer = setInterval(levels, 145);
      let tickNumber = 0;
      qualityTimer = setInterval(() => {
        if (!active || (!camera && !screen) || saver) return;
        tickNumber++;
        for (const peer of connections.values()) if (!peer.tier || tickNumber % 2 === 0) sample(peer);
      }, 1000);
      syncRoster(session);
      watch();
      host.tabIndex = -1;
      host.focus({ preventScroll: true });
    } catch (error) {
      clearCapture();
      if (destroyed) return;
      $('.rtc-state').textContent = tr('Not connected');
      $('.rtc-lobby p').textContent = errorText(error, mode);
      if (active) leave(tr('Call ended.'));
    } finally {
      joining = false;
      if (!destroyed && !active) showRing();
    }
  }
  let lastMedia = Promise.resolve();
  async function publish() {
    if (!active) return;
    const tasks = [...connections.values()].map((peer) => queue(peer, () => bind(peer)));
    setButtons();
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
    layout?.disconnect();
    hidden.abort();
    clearInterval(clock);
    clearTimeout(noticeTimer);
    clearCapture();
    clearInterval(levelTimer);
    clearInterval(qualityTimer);
    clearInterval(detailTimer);
    for (const id of meters.keys()) dropMeter(id);
    analyzerContext?.close().catch(() => {});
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
    if (id === 'preview' && !active && !joining) return meeting.preview();
    if (['listen', 'audio', 'video'].includes(id)) {
      await join(id);
      return;
    }
    if (id === 'saver') {
      saver = !saver;
      for (const peer of connections.values()) {
        peer.bad = peer.good = peer.tier = 0;
        peer.profiles = {};
      }
      button('saver').setAttribute('aria-pressed', String(saver));
      tell(saver ? tr('Data saver on') : tr('Automatic video quality'));
      rebalance();
      return;
    }
    if (id === 'close' || id === 'leave') {
      leave();
      return;
    }
    if (id === 'shrink' && active) {
      showDetails(false);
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
        audio.stop();
        audio = null;
      } else audio = await capture('audio');
    }
    if (id === 'camera') {
      if (camera) {
        camera.onended = null;
        camera.stop();
        camera = null;
      } else camera = await capture('video');
    }
    if (id === 'flip') {
      facing = facing === 'user' ? 'environment' : 'user';
      if (camera) {
        camera.onended = null;
        camera.stop();
        camera = null;
      }
      camera = await capture('video');
    }
    if (id === 'display') {
      if (screen) {
        screen.onended = null;
        screen.stop();
        screen = null;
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
    local: () => peers.find((item) => item.id === session?.peer),
    roster: () => peers,
    openDetails: showDetails,
    checkMedia: () => userMedia({ audio: audioConstraints, video: videoConstraints() }),
    explain: (error) => errorText(error, 'video'),
    startPreview: () => {
      lobby?.destroy();
      lobby = null;
    },
    restore: () => {
      if (!destroyed && !active && !joining) showRing();
    },
    canRelay: () =>
      hasRelay() && !session.relayOnly && connections.size > 0 && peers.every((p) => p.switchRoute),
    relay: async () => {
      if (!hasRelay() || session.relayOnly) return;
      const preferRelay = !peers.find((p) => p.id === session.peer)?.preferRelay;
      await send('route', { preferRelay });
      tell(preferRelay ? tr('Retrying via TURN…') : tr('Finding the best route…'));
    },
    canTalk: () => !audio && !button('mic').disabled,
    holdMic: async (valid) => {
      const track = await capture('audio');
      if (!track) return;
      if (!valid() || audio || !active) {
        track.stop();
        return;
      }
      audio = track;
      publish().catch(() => tell(tr('Check the input device.')));
      return () => {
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
    if (!btn || btn.disabled || ['details', 'dismiss', 'retry'].includes(btn.dataset.rtc)) return;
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
  window.addEventListener('pagehide', () => leave('', true), { signal: hidden.signal });
  return {
    leave,
    join,
    get active() {
      return active;
    },
    get participants() {
      return peers.length;
    },
  };
}
