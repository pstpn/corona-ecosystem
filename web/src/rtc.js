// Shared by the browser and the two native call views. No media starts on page load.
'use strict';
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
      if (r.frameHeight) stats.height = r.frameHeight;
    }
  }
  return stats;
}

function coronaRoom(host, options) {
  const { request, name, onClose, native = false } = options;
  const $ = (selector) => host.querySelector(selector);
  const icons = {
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
      <button type="button" data-rtc="retry" hidden>${tr('Reconnect')}</button>
    </aside>
    <div class="rtc-stage" data-total="0"></div>
    <div class="rtc-lobby"><div class="rtc-orb" aria-hidden="true"></div>
      <h2>${tr('Join the conversation')}</h2><p></p><div class="rtc-start">
      <button data-rtc="audio">${glyph('mic')} ${tr('Audio only')}</button>
      <button data-rtc="video">${glyph('camera')} ${tr('With video')}</button></div>
      <button class="rtc-listen" data-rtc="listen">${tr('Listen only')}</button>
    </div>
    <div class="rtc-notice" role="status" hidden></div>
    <div class="rtc-bottom" hidden>
      ${control('mic', tr('Mute microphone'))}${control('camera', tr('Turn on camera'))}${control('flip', tr('Switch camera'))}
      ${native || !navigator.mediaDevices?.getDisplayMedia ? '' : control('display', tr('Share screen'))}
      ${control('sound', tr('Enable playback'))}${control('leave', tr('End call'))}
    </div>`;
  const button = (id) => $('[data-rtc="' + id + '"]');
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
  const panel = $('.rtc-details'),
    trigger = button('details');
  let detailTimer,
    querying = false,
    deviceVersion = 0;
  function showDetails(show, focus = false) {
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
            stats = coronaMetrics(await peer.pc.getStats());
          } catch {}
          if (peer.closed || !info) return;
          const row = document.createElement('li'),
            name = document.createElement('b'),
            route = document.createElement('span'),
            metrics = document.createElement('small');
          name.textContent = info.name;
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
          const loss = stats.loss ?? stats.audioLoss;
          if (Number.isFinite(loss))
            fields.push(
              tr('Loss') + ' ' + (loss * 100).toLocaleString(lang, { maximumFractionDigits: 1 }) + '%'
            );
          if (stats.height && peer.sources.video?.track) fields.push('↑ ' + stats.height + 'p');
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
          if (!active || track !== (kind === 'audio' ? audio : camera) || (kind === 'video' && screen)) {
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
  const stage = $('.rtc-stage');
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
    featured = selected;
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
    button('camera').disabled = m.screen;
    button('flip').hidden = !m.camera || m.screen || (!native && !matchMedia('(pointer:coarse)').matches);
  }
  function updateState() {
    if (!session || destroyed) return;
    const failed = [...connections.values()].some((p) => p.failed);
    button('retry').hidden = !failed;
    const connected = [...connections.values()].filter(
      (p) =>
        p.pc.connectionState === 'connected' ||
        p.pc.iceConnectionState === 'connected' ||
        p.pc.iceConnectionState === 'completed'
    ).length;
    const status = failed
      ? tr('Reconnect')
      : peers.length === 1
        ? tr('Waiting for others')
        : connected === peers.length - 1
          ? tr('Connected ·') + ' ' + peers.length
          : connected
            ? tr('Connecting ·') + ' ' + (connected + 1) + (lang === 'ru' ? ' из ' : ' of ') + peers.length
            : tr('Connecting…');
    if ($('.rtc-state').textContent !== status) $('.rtc-state').textContent = status;
    $('.rtc-state').classList.toggle('is-online', connected > 0);
  }
  function play(el) {
    const result = el.play();
    if (result)
      result.catch((e) => {
        if (!destroyed && e.name === 'NotAllowedError') button('sound').hidden = false;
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
  function tile(info) {
    let view = tiles.get(info.id);
    const local = info.id === session.peer;
    if (!view) {
      view = document.createElement('section');
      view.className = 'rtc-tile';
      view.dataset.peer = info.id;
      view.innerHTML =
        '<div class="rtc-portrait"><span></span></div><video autoplay playsinline></video><div class="rtc-label"><b></b><span></span></div><button type="button" class="rtc-focus"></button>';
      view.querySelector('video').muted = local;
      const letters = info.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => Array.from(p)[0])
        .join('')
        .toUpperCase();
      view.querySelector('.rtc-portrait span').textContent = letters;
      view.style.setProperty('--shift', String((info.user * 68) % 310) + 'deg');
      view.querySelector('.rtc-label b').textContent = local ? info.name + ' ' + tr('· You') : info.name;
      view.querySelector('.rtc-focus').onclick = () => showTile(featured === view ? null : view);
      tiles.set(info.id, view);
      stage.append(view);
      showTile(featured);
    }
    const status = local ? media() : info;
    view.querySelector('.rtc-label span').innerHTML = status.mic ? '' : glyph('mic', true);
    view.classList.toggle('rtc-muted', !status.mic);
    view.classList.toggle('rtc-casting', status.screen);
    view.classList.toggle('rtc-mirror', local && facing === 'user' && !status.screen);
    const video = view.querySelector('video');
    if (local) {
      if (audio) meter(info.id, audio);
      else {
        dropMeter(info.id);
        view.style.setProperty('--level', 0);
        view.classList.remove('rtc-speaking');
      }
      const track = live(screen) ? screen : camera;
      if (track && video.srcObject?.getVideoTracks()[0] !== track) {
        video.srcObject = new MediaStream([track]);
        play(video);
      }
      if (!track) video.srcObject = null;
    }
    const track = video.srcObject?.getVideoTracks()[0];
    const visible = (status.camera || status.screen) && track?.readyState === 'live' && !track.muted;
    view.classList.toggle('rtc-visible', !!visible);
    if (featured === view && !status.camera && !status.screen) showTile(null);
    return view;
  }
  function release(peer) {
    peer.closed = true;
    dropMeter(peer.id);
    clearTimeout(peer.timer);
    peer.pc.onicecandidate =
      peer.pc.ontrack =
      peer.pc.onconnectionstatechange =
      peer.pc.oniceconnectionstatechange =
        null;
    peer.pc.close();
    connections.delete(peer.id);
    const view = tiles.get(peer.id);
    if (view) {
      view.querySelector('video').srcObject = null;
      view.remove();
      tiles.delete(peer.id);
      if (featured === view) showTile(null);
    }
  }
  // The participant with the smaller random ID is the sole offerer. Both
  // directions reserve audio and video before the first answer, avoiding
  // renegotiation collisions when cameras, microphones or screens change.
  function createPeer(other) {
    const pc = new RTCPeerConnection({
      iceServers: session.iceServers || [],
      iceTransportPolicy: session.relayOnly ? 'relay' : 'all',
      bundlePolicy: 'max-bundle',
    });
    const remote = new MediaStream();
    const peer = {
      pc,
      id: other.id,
      remote,
      sources: {},
      ice: [],
      leader: session.peer < other.id,
      closed: false,
      work: Promise.resolve(),
      retries: 0,
      nextTry: 0,
    };
    connections.set(other.id, peer);
    const view = tile(other),
      video = view.querySelector('video');
    video.srcObject = remote;
    pc.ontrack = ({ track }) => {
      if (!remote.getTracks().includes(track)) remote.addTrack(track);
      if (track.kind === 'audio') meter(other.id, track);
      const sync = () => {
        const info = peers.find((x) => x.id === peer.id);
        if (info && !destroyed && !peer.closed) {
          tile(info);
          play(video);
        }
      };
      track.onunmute = track.onmute = track.onended = sync;
      sync();
    };
    peer.transmit = async (data) => {
      if (!active || peer.closed) return;
      try {
        await send('signal', { to: peer.id, data });
      } catch (e) {
        if (!peer.closed && e.code !== 404) tell(tr('A connection is being retried.'));
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) peer.transmit({ candidate: candidate.toJSON() });
    };
    // Only the offerer creates a restart offer. A single retry timer covers
    // both ICE and transport events, which may fire for the same outage.
    const connected = () =>
      pc.connectionState === 'connected' && !['failed', 'disconnected'].includes(pc.iceConnectionState);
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
    schedule(15000);
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
      if (!active || peer.closed) return;
      if (connected()) {
        clearTimeout(peer.timer);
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
    const links = Math.max(1, connections.size);
    const tier = baseline ? 0 : saver ? 2 : peer.tier || 0;
    const saving = tier === 2;
    const sharing = !!screen;
    const standard = links > 2 ? 360 : links === 2 ? 540 : 720;
    const height = sharing ? [1080, 900, 720][tier] : [standard, Math.min(standard, 450), 270][tier];
    const fps = sharing ? [14, 10, 6][tier] : [links > 2 ? 18 : 24, links > 2 ? 15 : 19, 14][tier];
    const bitrate = Math.floor(
      Math.min(
        (saving ? 950000 : 2300000) / links,
        sharing
          ? saving
            ? 530000
            : 1500000
          : saving
            ? saver
              ? 300000
              : 235000
            : links > 2
              ? 540000
              : links === 2
                ? 900000
                : 1350000
      )
    );
    return {
      height,
      fps,
      bitrate: tier === 1 ? Math.floor(bitrate * 0.66) : bitrate,
      preference: !sharing && tier > 0 ? 'maintain-framerate' : 'maintain-resolution',
    };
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
    const sender = peer.sources.video;
    const track = sender?.track;
    if (!track || !sender.setParameters || !sender.getParameters) return;
    const { height, fps, bitrate, preference } = limits(peer);
    const input = track.getSettings?.() || {};
    const scale = Math.max(1, Math.min(input.height || height, input.width || height) / height);
    const signature = [track.id, bitrate, fps, scale, preference].join('/');
    if (peer.profile === signature) return;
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
      peer.profile = signature;
    } catch {
      // Some WebViews expose the encodings but reject scaling or frame-rate changes.
      try {
        const params = sender.getParameters();
        if (params.encodings?.length) {
          for (const row of params.encodings) row.maxBitrate = bitrate;
          await sender.setParameters(params);
          peer.profile = signature;
        }
      } catch {}
    }
  }
  function rebalance() {
    if (!active) return;
    const profile = [saver, Math.min(3, connections.size), camera?.id].join('/');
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
  async function sample(peer) {
    if (peer.sampling || peer.closed || !active || !peer.sources.video?.track || saver) return;
    const track = peer.sources.video.track;
    peer.sampling = true;
    try {
      const stats = coronaMetrics(await peer.pc.getStats());
      if (!active || saver || peer.closed || peer.sources.video?.track !== track || !stats.frames) return;
      if (coronaQualityStep(peer, stats, limits(peer, true).bitrate, limits(peer).bitrate)) {
        peer.profile = '';
        queue(peer, () => tune(peer));
      }
    } catch {
    } finally {
      peer.sampling = false;
    }
  }
  async function bind(peer) {
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = transceiver.receiver.track.kind;
      transceiver.direction = 'sendrecv';
      peer.sources[kind] = transceiver.sender;
      const source = kind === 'audio' ? audio : screen || camera;
      if (transceiver.sender.track !== source) await transceiver.sender.replaceTrack(source);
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
    version = data.version;
    peers = data.peers;
    for (const peer of [...connections.values()]) if (!peers.some((p) => p.id === peer.id)) release(peer);
    $('.rtc-stage').dataset.total = peers.length;
    if (!layout) adjustGrid();
    const self = peers.find((info) => info.id === session.peer);
    if (self) tile(self);
    for (const info of peers.filter((p) => p !== self)) {
      if (!connections.has(info.id)) createPeer(info);
      tile(info);
    }
    updateState();
    setButtons();
    if (previous !== peers.length) rebalance();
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
        if ([401, 403, 404, 409, 410].includes(e.code) || ++failures > 6) {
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
    width: { ideal: saver ? 480 : connections.size > 2 ? 640 : connections.size === 2 ? 960 : 1280 },
    height: { ideal: saver ? 270 : connections.size > 2 ? 360 : connections.size === 2 ? 540 : 720 },
    frameRate: { ideal: saver ? 14 : connections.size > 2 ? 18 : 24, max: saver ? 16 : 30 },
    facingMode: { ideal: facing },
  });
  async function capture(kind, deviceId) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error(tr('Use HTTPS or open Corona on this computer to use media.'));
    const input = await navigator.mediaDevices.getUserMedia(
      kind === 'audio'
        ? { audio: deviceId ? { ...audioConstraints, deviceId: { exact: deviceId } } : audioConstraints }
        : { video: deviceId ? { ...videoConstraints(), deviceId: { exact: deviceId } } : videoConstraints() }
    );
    const track = input.getTracks()[0];
    try {
      track.contentHint = kind === 'audio' ? 'speech' : '';
    } catch {}
    return own(track);
  }
  function errorText(error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return tr('Access was not granted. Check your camera and microphone settings or listen only.');
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError')
      return tr('Device unavailable. Choose another way to join.');
    return error.message || tr('Unable to open the call.');
  }
  async function join(mode) {
    if (active || joining || destroyed) return;
    joining = true;
    $('.rtc-state').textContent = tr('Connecting…');
    try {
      if (!analyzerContext)
        try {
          analyzerContext = new AudioContext();
          analyzerContext.resume().catch(() => {});
        } catch {}
      if (!window.RTCPeerConnection) throw Error(tr('This browser does not support WebRTC.'));
      if (mode === 'video') {
        if (!navigator.mediaDevices?.getUserMedia)
          throw Error(tr('Use HTTPS or open Corona on this computer to use media.'));
        const input = await navigator.mediaDevices.getUserMedia({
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
      session = await send('join', { device, ...media() });
      if (destroyed) {
        send('leave').catch(() => {});
        return;
      }
      active = true;
      trigger.disabled = false;
      $('.rtc-lobby').hidden = true;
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
      button('mic').focus({ preventScroll: true });
    } catch (error) {
      clearCapture();
      if (destroyed) return;
      $('.rtc-state').textContent = tr('Not connected');
      $('.rtc-lobby p').textContent = errorText(error);
      if (active) leave(tr('Call ended.'));
    } finally {
      joining = false;
    }
  }
  async function publish() {
    if (!active) return;
    const tasks = [];
    for (const peer of connections.values())
      tasks.push(
        queue(peer, async () => {
          if (peer.sources.audio && peer.sources.audio.track !== audio)
            await peer.sources.audio.replaceTrack(audio);
          if (peer.sources.video && peer.sources.video.track !== (screen || camera))
            await peer.sources.video.replaceTrack(screen || camera);
        })
      );
    setButtons();
    if (!panel.hidden) refreshDevices();
    const me = peers.find((info) => info.id === session.peer);
    if (me) tile(me);
    await Promise.all(tasks);
    rebalance();
    await send('media', media());
  }
  function leave(reason = '', beacon = false) {
    if (destroyed) return;
    destroyed = true;
    active = false;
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
    if (['listen', 'audio', 'video'].includes(id)) {
      await join(id);
      return;
    }
    if (id === 'saver') {
      saver = !saver;
      for (const peer of connections.values()) {
        peer.bad = peer.good = peer.tier = 0;
        peer.profile = '';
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
    if (id === 'shrink') {
      showDetails(false);
      options.minimize?.();
      return;
    }
    if (!active) return;
    if (id === 'sound') {
      button('sound').hidden = true;
      for (const view of tiles.values()) play(view.querySelector('video'));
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
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 12, max: 15 }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        screen = own(stream.getVideoTracks()[0]);
        if (screen)
          try {
            screen.contentHint = 'detail';
          } catch {}
        if (camera) {
          camera.onended = null;
          camera.stop();
          camera = null;
        }
      }
    }
    await publish();
  }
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
      tell(errorText(e));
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
