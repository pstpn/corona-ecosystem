'use strict';

// Keep only public video identifiers. A pasted URL, its tracking query
// and the local filename never become part of the call's shared state.
const videoServices = Object.freeze({ youtube: 'YouTube', vimeo: 'Vimeo', rutube: 'RUTUBE', vk: 'VK Видео' });

function watchSource(input) {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > 2048 || /[\s\\]/.test(raw) || /^(?:https?:\/\/)?\//i.test(raw)) return null;
  let url;
  try {
    url = new URL(raw.includes('://') ? raw : 'https://' + raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/^(www|m)\./, '');
  const path = url.pathname.replace(/\/$/, '');
  let kind, source;
  if (['youtu.be', 'youtube.com', 'youtube-nocookie.com'].includes(host)) {
    kind = 'youtube';
    source =
      host === 'youtu.be'
        ? path.slice(1)
        : path === '/watch'
          ? url.searchParams.get('v')
          : /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(path)?.[1];
    if (!source || !/^[\w-]{11}$/.test(source)) return null;
  } else if (['vimeo.com', 'player.vimeo.com'].includes(host)) {
    kind = 'vimeo';
    source = /^\/(?:video\/)?([1-9]\d{0,18})$/.exec(path)?.[1];
    if (url.searchParams.has('h')) return null;
  } else if (host === 'rutube.ru') {
    kind = 'rutube';
    source = /^\/(?:video|shorts|play\/embed)\/([a-f0-9]{32})$/i.exec(path)?.[1]?.toLowerCase();
  } else if (['vkvideo.ru', 'vk.com', 'vk.ru'].includes(host)) {
    kind = 'vk';
    if (path === '/video_ext.php') source = url.searchParams.get('oid') + '_' + url.searchParams.get('id');
    else source = /^\/video(-?\d+_\d+)$/.exec(path)?.[1];
    if (!source || !/^-?[1-9]\d{0,18}_[1-9]\d{0,18}$/.test(source)) return null;
  }
  if (!source) return null;
  const time = url.searchParams.get('t') || url.searchParams.get('start') || url.hash.replace(/^#t=/, '');
  const parts = /^(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s?)?$/.exec(time);
  const position = parts
    ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)
    : 0;
  return { kind, source, position: position <= 604800 ? position : 0 };
}

function playerAddress({ kind, source }, origin) {
  if (typeof source !== 'string') return null;
  // Validate again on receipt. Other participants can never choose a frame
  // host, a script URL, a referrer path or additional player parameters.
  switch (kind) {
    case 'youtube':
      if (/^[\w-]{11}$/.test(source))
        return new URL(
          'https://www.youtube-nocookie.com/embed/' +
            source +
            '?enablejsapi=1&playsinline=1&origin=' +
            encodeURIComponent(origin)
        );
      break;
    case 'vimeo':
      if (/^[1-9]\d{0,18}$/.test(source))
        return new URL('https://player.vimeo.com/video/' + source + '?dnt=1&playsinline=1');
      break;
    case 'rutube':
      if (/^[a-f0-9]{32}$/.test(source)) return new URL('https://rutube.ru/play/embed/' + source);
      break;
    case 'vk':
      if (/^-?[1-9]\d{0,18}_[1-9]\d{0,18}$/.test(source)) {
        const [owner, id] = source.split('_');
        return new URL('https://vkvideo.ru/video_ext.php?oid=' + owner + '&id=' + id + '&js_api=1');
      }
  }
  return null;
}

function watchTime(seconds) {
  const s = Math.floor(Math.max(0, Number.isFinite(seconds) ? seconds : 0));
  const pair = (n) => String(n).padStart(2, '0');
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + pair(Math.floor(s / 60) % 60) + ':' + pair(s % 60);
}

function watchPosition(snapshot, elapsed) {
  const time =
    snapshot.position + (snapshot.playing ? Math.max(0, elapsed / 1000 - (snapshot.countdown || 0)) : 0);
  return Math.min(snapshot.duration || 604800, time);
}

// One external frame, created only after this viewer chooses to join.
// The provider never receives a call key, Drive URL, or user profile.
function embeddedMovie(container, source, change) {
  const address = playerAddress(source, location.origin);
  if (!address) throw Error(tr('Check the video source and playback time.'));
  const frame = document.createElement('iframe');
  frame.title = videoServices[source.kind];
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  const { kind } = source;
  let closed = false,
    ready = false,
    handshake,
    timeout;
  function send(data) {
    if (!closed)
      frame.contentWindow?.postMessage(
        kind === 'youtube' || kind === 'rutube' ? JSON.stringify(data) : data,
        address.origin
      );
  }
  function youtube(event, func, args) {
    send({ event, func, args, id: 1, channel: 'widget' });
  }
  function command(name, time) {
    if (kind === 'youtube')
      youtube(
        'command',
        { play: 'playVideo', pause: 'pauseVideo', seek: 'seekTo' }[name],
        name === 'seek' ? [time, true] : []
      );
    if (kind === 'vimeo') send({ method: name === 'seek' ? 'setCurrentTime' : name, value: time });
    if (kind === 'vk') send({ method: name, time });
    if (kind === 'rutube')
      send({
        type: 'player:' + (name === 'seek' ? 'setCurrentTime' : name),
        data: time == null ? {} : { time },
      });
  }
  function signalReady() {
    if (ready || closed) return false;
    ready = true;
    clearInterval(handshake);
    clearTimeout(timeout);
    if (kind === 'youtube') {
      for (const key of ['onStateChange', 'onError', 'onAutoplayBlocked'])
        youtube('command', 'addEventListener', [key]);
    } else if (kind === 'vimeo') {
      for (const event of [
        'play',
        'pause',
        'seeked',
        'timeupdate',
        'ended',
        'error',
        'bufferstart',
        'bufferend',
      ])
        send({ method: 'addEventListener', value: event });
      send({ method: 'getDuration' });
    }
    // Deliver the first sample and the ready flag atomically. Emitting
    // the frame's initial zero after a seek would overwrite a linked time.
    return true;
  }
  function receive(event) {
    if (closed || event.source !== frame.contentWindow || event.origin !== address.origin) return;
    let m = event.data;
    if (typeof m === 'string') {
      if (m.length > 131072) return;
      try {
        m = JSON.parse(m);
      } catch {
        return;
      }
    }
    if (!m || typeof m !== 'object') return;
    if (kind === 'youtube') {
      if (m.event === 'onError') return change({ error: true });
      if (m.event === 'onAutoplayBlocked') return change({ blocked: true });
      const first = ['onReady', 'initialDelivery', 'infoDelivery'].includes(m.event) && signalReady();
      const state = m.event === 'onStateChange' ? m.info : m.info?.playerState;
      if (!ready) return;
      change({
        ready: first,
        time: m.info?.currentTime,
        duration: m.info?.duration,
        playing: state === 1 ? true : [0, 2].includes(state) ? false : undefined,
        buffering: state === 3 ? true : [0, 1, 2].includes(state) ? false : undefined,
        ended: state === 0,
      });
    } else if (kind === 'vimeo') {
      if (m.event === 'error') return change({ error: true });
      const first = (m.event === 'ready' || m.method === 'ping') && signalReady();
      if (!ready) return;
      change({
        ready: first,
        time: m.data?.seconds,
        duration: m.method === 'getDuration' ? m.value : m.data?.duration,
        playing: m.event === 'play' ? true : ['pause', 'ended'].includes(m.event) ? false : undefined,
        seek: m.event === 'seeked',
        ended: m.event === 'ended',
        buffering: m.event === 'bufferstart' ? true : m.event === 'bufferend' ? false : undefined,
      });
    } else if (kind === 'rutube') {
      if (m.type === 'player:error') return change({ error: true });
      const first = (m.type === 'player:ready' || m.type === 'player:init') && signalReady();
      if (!ready) return;
      const state = m.type === 'player:changeState' ? m.data?.state : null;
      change({
        ready: first,
        time: m.data?.time,
        duration: m.data?.duration,
        playing:
          state === 'playing'
            ? true
            : ['paused', 'stopped', 'ended'].includes(state) || m.type === 'player:playComplete'
              ? false
              : undefined,
        seek: state === 'seeking',
        ended: m.type === 'player:playComplete',
        buffering: state === 'buffering' ? true : state === 'playing' ? false : undefined,
      });
    } else if (kind === 'vk') {
      if (m.event === 'error' || m.state === 'error') return change({ error: true });
      const first = m.event === 'inited' && signalReady();
      if (!ready) return;
      change({
        ready: first,
        time: m.time,
        duration: m.duration,
        playing: m.state === 'playing' ? true : ['paused', 'ended'].includes(m.state) ? false : undefined,
        seek: m.event === 'seeked',
        ended: m.state === 'ended',
      });
    }
  }
  function connect() {
    if (kind === 'youtube') youtube('listening');
    if (kind === 'vimeo') send({ method: 'ping' });
    if (kind === 'vk') send({ method: 'init' });
  }
  window.addEventListener('message', receive);
  frame.onload = () => {
    if (!ready) connect();
  };
  frame.src = address.href;
  container.replaceChildren(frame);
  if (kind !== 'rutube') handshake = setInterval(connect, 600);
  timeout = setTimeout(() => {
    clearInterval(handshake);
    if (!ready) change({ error: true });
  }, 15000);
  return {
    play: () => command('play'),
    pause: () => command('pause'),
    seek: (time) => command('seek', time),
    destroy() {
      closed = true;
      clearTimeout(timeout);
      clearInterval(handshake);
      window.removeEventListener('message', receive);
      frame.onload = null;
      frame.remove();
    },
  };
}

// A small clock difference is cheaper to correct by adjusting the speed
// than by discarding a decoded frame and requesting another byte range.
function movieCorrection(drift, rate, canSeek) {
  const gap = Math.abs(drift);
  if (gap > 0.75 && canSeek) return { seek: true, rate: 1 };
  if (gap < (rate === 1 ? 0.18 : 0.06)) return { seek: false, rate: 1 };
  return { seek: false, rate: drift > 0 ? 1.06 : 0.94 };
}

function ownedMovie(container, src, change) {
  const video = document.createElement('video');
  video.controls = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('controlslist', 'noremoteplayback nodownload');
  const events = new AbortController();
  const prepare = setTimeout(() => change({ error: true }), 30000);
  let rate = 1;
  function setRate(value) {
    rate = value;
    if (video.playbackRate !== value) video.playbackRate = value;
  }
  for (const name of [
    'loadedmetadata',
    'play',
    'playing',
    'pause',
    'seeked',
    'timeupdate',
    'ended',
    'waiting',
    'canplay',
    'error',
    'ratechange',
  ]) {
    video.addEventListener(
      name,
      () => {
        if (name === 'loadedmetadata' || name === 'error') clearTimeout(prepare);
        if (name === 'ratechange') return setRate(rate);
        if (name === 'pause' || name === 'ended') setRate(1);
        if (name === 'error') return change({ error: true });
        change({
          ready: name === 'loadedmetadata',
          time: video.currentTime,
          duration: video.duration,
          playing: name === 'playing' ? true : ['pause', 'ended'].includes(name) ? false : undefined,
          seek: name === 'seeked',
          ended: name === 'ended',
          buffering:
            name === 'waiting'
              ? true
              : ['canplay', 'playing', 'pause', 'seeked', 'ended'].includes(name)
                ? false
                : undefined,
        });
      },
      { signal: events.signal }
    );
  }
  video.src = src;
  container.replaceChildren(video);
  return {
    position: () => video.currentTime,
    follow(at, canSeek) {
      if (video.seeking || video.paused || video.readyState < 2) return false;
      const correction = movieCorrection(at - video.currentTime, rate, canSeek);
      setRate(correction.rate);
      if (correction.seek) video.currentTime = at;
      return correction.seek;
    },
    normalSpeed: () => setRate(1),
    play: () =>
      video.play().catch((error) => {
        if (!events.signal.aborted && error.name !== 'AbortError') change({ blocked: true });
      }),
    pause: () => video.pause(),
    seek: (time) => {
      setRate(1);
      if (video.readyState > 0) video.currentTime = time;
    },
    destroy() {
      clearTimeout(prepare);
      events.abort();
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
    },
  };
}
