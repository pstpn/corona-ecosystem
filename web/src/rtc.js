// Shared by the browser and the two native call views. No media starts on page load.
'use strict';
function coronaRoom(host, options) {
  const { request, name, onClose, native = false } = options;
  const $ = (selector) => host.querySelector(selector);
  const icons = {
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
    return `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[id]}${off ? '<path d="M3 3l18 18"/>' : ''}</svg>`;
  }
  const control = (id, title) =>
    `<button type="button" class="rtc-button" data-rtc="${id}" title="${title}" aria-label="${title}">${glyph(id)}</button>`;
  host.innerHTML = `<div class="rtc-top"><div><strong></strong><div class="rtc-state" role="status">Ready to join</div></div><div class="rtc-tools"><time></time>${native ? '' : control('shrink', 'Minimize call')}${control('close', 'Close call')}</div></div>
    <div class="rtc-stage" data-total="0"></div>
    <div class="rtc-lobby"><div class="rtc-orb" aria-hidden="true"></div>
      <h2>Join the conversation</h2><p></p><div class="rtc-start">
      <button data-rtc="audio">${glyph('mic')} Audio only</button>
      <button data-rtc="video">${glyph('camera')} With video</button></div>
      <button class="rtc-listen" data-rtc="listen">Listen only</button>
    </div>
    <div class="rtc-notice" role="status" hidden></div>
    <div class="rtc-bottom" hidden>
      ${control('mic', 'Mute microphone')}${control('camera', 'Turn on camera')}${control('flip', 'Switch camera')}
      ${native || !navigator.mediaDevices?.getDisplayMedia ? '' : control('display', 'Share screen')}
      ${control('sound', 'Enable playback')}${control('leave', 'End call')}
    </div>`;
  const button = (id) => $('[data-rtc="' + id + '"]');
  $('.rtc-top strong').textContent = name;
  $('.rtc-lobby p').textContent =
    'Choose how to join. You can change your microphone and camera at any time.';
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
        ? 'Return to grid'
        : 'Enlarge video for ' + view.querySelector('.rtc-label b').textContent;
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
    el.setAttribute('aria-label', label);
    el.title = label;
    el.setAttribute('aria-pressed', String(enabled));
    el.innerHTML = glyph(id, slashes && !enabled);
  }
  function setButtons() {
    const m = media();
    toggle('mic', m.mic ? 'Mute microphone' : 'Turn on microphone', m.mic);
    toggle('camera', m.camera ? 'Turn off camera' : 'Turn on camera', m.camera);
    toggle('display', m.screen ? 'Stop sharing' : 'Share screen', m.screen, false);
    button('camera').disabled = m.screen;
    button('flip').hidden = !m.camera || m.screen || (!native && !matchMedia('(pointer:coarse)').matches);
  }
  function updateState() {
    if (!session || destroyed) return;
    const connected = [...connections.values()].filter(
      (p) =>
        p.pc.connectionState === 'connected' ||
        p.pc.iceConnectionState === 'connected' ||
        p.pc.iceConnectionState === 'completed'
    ).length;
    const status =
      peers.length === 1
        ? 'Waiting for others'
        : connected === peers.length - 1
          ? 'Connected · ' + peers.length + ' people'
          : connected
            ? 'Connecting · ' + (connected + 1) + ' of ' + peers.length
            : 'Connecting…';
    $('.rtc-state').textContent = status;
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
    if (document.hidden) return;
    for (const [id, m] of meters) {
      const view = tiles.get(id);
      if (!view) continue;
      m.analyzer.getByteTimeDomainData(m.buf);
      let power = 0;
      for (const value of m.buf) power += (value - 128) ** 2;
      const level = Math.min(1, Math.sqrt(power / m.buf.length) / 26);
      const volume = view.classList.contains('rtc-muted') ? 0 : level;
      view.style.setProperty('--level', volume.toFixed(2));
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
      view.querySelector('.rtc-label b').textContent = local ? info.name + ' · You' : info.name;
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
    peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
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
        if (!peer.closed && e.code !== 404) tell('A connection is being retried.');
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) peer.transmit({ candidate: candidate.toJSON() });
    };
    peer.restart = () => {
      if (peer.closed || !active || peer.retries >= 3 || pc.signalingState !== 'stable') return;
      peer.retries++;
      if (peer.leader) queue(peer, () => offer(peer, true));
      else peer.transmit({ restart: true });
      if (peer.retries >= 3) tell('A connection failed. Check whether the host has a TURN relay.', true);
    };
    peer.timer = setTimeout(() => {
      if (active && !peer.closed && pc.connectionState !== 'connected') {
        tell('Still connecting. Check the host’s relay settings or try rejoining.', true);
        peer.restart();
      }
    }, 15000);
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
      if (!active || peer.closed) return;
      updateState();
      if (pc.connectionState === 'connected' || pc.iceConnectionState === 'completed') {
        clearTimeout(peer.timer);
        if ($('.rtc-notice')?.textContent.startsWith('Still connecting')) tell('');
        peer.retries = 0;
      } else if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
        peer.restart();
      } else if (pc.connectionState === 'disconnected') {
        clearTimeout(peer.timer);
        peer.timer = setTimeout(peer.restart, 6000);
      }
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
          tell('Unable to connect one participant. Try rejoining.');
        }
      });
    return peer.work;
  }
  async function bind(peer) {
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = transceiver.receiver.track.kind;
      transceiver.direction = 'sendrecv';
      peer.sources[kind] = transceiver.sender;
      await transceiver.sender.replaceTrack(kind === 'audio' ? audio : screen || camera);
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
      if (peer.leader && peer.retries < 3) peer.restart();
      return;
    }
    if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
      else peer.ice.push(data.candidate);
      return;
    }
    const desc = data.description;
    if (!desc || desc.type !== (peer.leader ? 'answer' : 'offer')) return;
    await pc.setRemoteDescription(desc);
    for (const candidate of peer.ice.splice(0)) await pc.addIceCandidate(candidate);
    if (!peer.leader) {
      await bind(peer);
      await pc.setLocalDescription(await pc.createAnswer());
      await peer.transmit({ description: pc.localDescription.toJSON() });
    }
  }
  function syncRoster(data) {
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
  }
  async function watch() {
    let failures = 0;
    while (active) {
      try {
        const result = await send('poll', { after: serial, version });
        if (!active) return;
        if (failures) tell('');
        failures = 0;
        syncRoster(result);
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
          leave('Call ended.');
          return;
        }
        tell('Reconnecting to your server…', true);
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
      if (active) publish().catch(() => tell('Check the input device.'));
    };
    return track;
  }
  const audioConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const videoConstraints = () => ({
    width: { ideal: 960 },
    height: { ideal: 540 },
    frameRate: { ideal: 24, max: 30 },
    facingMode: { ideal: facing },
  });
  async function capture(kind) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error('Use HTTPS or open Corona on this computer to use media.');
    const input = await navigator.mediaDevices.getUserMedia(
      kind === 'audio' ? { audio: audioConstraints } : { video: videoConstraints() }
    );
    return own(input.getTracks()[0]);
  }
  function errorText(error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return 'Access was not granted. Check your camera and microphone settings or listen only.';
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError')
      return 'Device unavailable. Choose another way to join.';
    return error.message || 'Unable to open the call.';
  }
  async function join(mode) {
    if (active || joining || destroyed) return;
    joining = true;
    $('.rtc-state').textContent = 'Connecting…';
    try {
      if (!analyzerContext)
        try {
          analyzerContext = new AudioContext();
          analyzerContext.resume().catch(() => {});
        } catch {}
      if (!window.RTCPeerConnection) throw Error('This browser does not support WebRTC.');
      if (mode !== 'listen') audio = await capture('audio');
      if (destroyed) return;
      if (mode === 'video') camera = await capture('video');
      if (destroyed) return;
      session = await send('join', { device, ...media() });
      if (destroyed) {
        send('leave').catch(() => {});
        return;
      }
      active = true;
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
      levelTimer = setInterval(levels, 110);
      syncRoster(session);
      watch();
      button('mic').focus({ preventScroll: true });
    } catch (error) {
      clearCapture();
      if (destroyed) return;
      $('.rtc-state').textContent = 'Not connected';
      $('.rtc-lobby p').textContent = errorText(error);
      if (active) leave('Call ended.');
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
          if (peer.sources.audio) await peer.sources.audio.replaceTrack(audio);
          if (peer.sources.video) await peer.sources.video.replaceTrack(screen || camera);
        })
      );
    setButtons();
    const me = peers.find((info) => info.id === session.peer);
    if (me) tile(me);
    await Promise.all(tasks);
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
    if (id === 'close' || id === 'leave') {
      leave();
      return;
    }
    if (id === 'shrink') {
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
          video: { frameRate: { ideal: 15 } },
          audio: false,
        });
        screen = own(stream.getVideoTracks()[0]);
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
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      await action(btn.dataset.rtc);
    } catch (e) {
      tell(errorText(e));
      if (active) await publish().catch(() => {});
    } finally {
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
