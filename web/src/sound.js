'use strict';
// Local ambient sound. No device input or network access.
function ringSound(button, surface, translate, viewOptions) {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!button || !surface || !Audio) {
    if (button) button.hidden = true;
    return () => {};
  }
  const scope = new AbortController();
  const on = (node, event, handler) => node.addEventListener(event, handler, { signal: scope.signal });
  const voices = [];
  const tuning = [];
  let room,
    position = 0,
    elevation = 0,
    since = 0,
    released = -10,
    tail = 0,
    depth = 0,
    openness = 0;
  let phase = 0,
    motion = 0,
    bass;
  let context,
    master,
    closeTimer,
    shade,
    sides,
    bed,
    lastTime = 0,
    pressure = 0;
  let enabled = false,
    visible = true,
    disposed = false;
  let contact = null,
    driftTimer = 0;
  const bars = document.createElement('span');
  bars.className = 'level-bars';
  bars.setAttribute('aria-hidden', 'true');
  for (const height of [5, 11, 17, 8, 13, 6]) {
    const bar = document.createElement('i');
    bar.style.height = height + 'px';
    bars.append(bar);
  }
  const volume = document.createElement('input');
  volume.type = 'range';
  volume.className = 'ring-volume';
  volume.min = '1';
  volume.max = '100';
  volume.step = '1';
  volume.value = '29';
  volume.hidden = true;
  const dock = document.createElement('div');
  dock.className = 'sound-dock';
  button.before(dock);
  dock.append(volume, button);
  const gain = () => (Number(volume.value) / 100) * 0.225;
  const adjust = () => {
    if (enabled && visible && context && !document.hidden)
      master.gain.setTargetAtTime(gain(), context.currentTime, 0.065);
  };
  on(volume, 'input', adjust);
  const label = document.createElement('span');
  button.replaceChildren(bars, label);
  const setLabel = () => {
    label.textContent = enabled ? translate('Sound on', 'Звук вкл.') : translate('Sound off', 'Звук выкл.');
    button.title = enabled
      ? translate(
          'Mute. Hold for deeper bass. Drag to move the sound.',
          'Выключить звук. Удерживайте кольцо, чтобы добавить бас. Ведите влево или вправо, чтобы сместить звук.'
        )
      : translate('Enable sound', 'Включить звук');
    button.setAttribute('aria-label', label.textContent + ' · ' + button.title);
    volume.hidden = !enabled;
    volume.setAttribute('aria-label', translate('Ring volume', 'Громкость кольца'));
    button.setAttribute('aria-pressed', String(enabled));
  };
  setLabel();
  // Low-pass a band of noise before it loops. Prime the filter with the last
  // samples of the same buffer so the two ends behave like any adjacent samples.
  function texture(duration, corner) {
    const rate = context.sampleRate;
    const length = Math.floor(rate * duration),
      buffer = context.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    const alpha = 1 - Math.exp((-2 * Math.PI * corner) / rate);
    const level = Math.sqrt((3 * (2 - alpha)) / alpha) * 0.31;
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    let value = 0;
    for (let i = -Math.floor(0.04 * rate); i < length; i++) {
      value += alpha * (data[i < 0 ? length + i : i] - value);
      if (i >= 0) data[i] = value * level;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start();
    return source;
  }
  // A pair of quiet, damped reflections, with the dry bass outside the effect.
  function space() {
    const pan = context.createStereoPanner?.();
    const dry = pan || context.createGain();
    const presence = context.createBiquadFilter();
    presence.type = 'highshelf';
    presence.frequency.value = 245;
    dry.connect(presence);
    presence.connect(master);
    const send = context.createGain();
    send.gain.value = 0;
    presence.connect(send);
    const split = context.createChannelSplitter(2),
      pair = context.createChannelMerger(2);
    send.connect(split);
    for (const [side, time] of [0.257, 0.391].entries()) {
      const echo = context.createDelay(1);
      echo.delayTime.value = time;
      const tone = context.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 790;
      tone.Q.value = -4;
      const feedback = context.createGain();
      feedback.gain.value = 0.34;
      split.connect(echo, side, 0);
      echo.connect(tone);
      tone.connect(pair, 0, 1 - side);
      tone.connect(feedback);
      feedback.connect(echo);
    }
    const cut = context.createBiquadFilter();
    cut.type = 'highpass';
    cut.frequency.value = 145;
    cut.Q.value = -4;
    pair.connect(cut);
    cut.connect(master);
    return { dry, pan, send, presence };
  }
  function construct() {
    context = new Audio({ latencyHint: 'interactive' });
    master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);
    room = space();
    const bassCut = context.createBiquadFilter();
    bassCut.type = 'highpass';
    bassCut.frequency.value = 57;
    bassCut.Q.value = -4;
    shade = context.createBiquadFilter();
    shade.type = 'lowpass';
    shade.frequency.value = 930;
    shade.Q.value = -5;
    const air = context.createGain();
    air.gain.value = 0.18;
    bassCut.connect(shade);
    shade.connect(air);
    air.connect(master);
    // A shared low band keeps the image centered. Independent, shorter layers
    // give headphones some width without affecting mono playback.
    bed = texture(13.231, 108);
    bed.connect(bassCut);
    sides = context.createGain();
    sides.gain.value = 0.44;
    sides.connect(bassCut);
    const pair = context.createChannelMerger(2);
    texture(8.903, 266).connect(pair, 0, 0);
    texture(10.323, 266).connect(pair, 0, 1);
    pair.connect(sides);
    // Each pitch fades in and out of a shared chord. No note retriggers on contact.
    const soft = context.createPeriodicWave(
      new Float32Array(5),
      new Float32Array([0, 1, 0.195, 0.057, 0.015])
    );
    for (const [i, pitch] of [
      73.416, 110, 123.471, 146.832, 164.814, 184.997, 220, 277.183, 329.628,
    ].entries()) {
      const gain = context.createGain();
      gain.gain.value = 0;
      gain.connect(room.dry);
      for (const side of [-1, 1]) {
        const osc = context.createOscillator();
        osc.setPeriodicWave(soft);
        tuning.push(osc.detune);
        osc.frequency.value = pitch * (1 + side * (0.00085 + 0.00014 * (i % 3)));
        const volume = context.createGain();
        volume.gain.value = side === 1 ? 0.59 : 0.41;
        osc.connect(volume);
        if (context.createStereoPanner) {
          const pan = context.createStereoPanner();
          pan.pan.value = side * (i < 2 ? 0.13 : 0.55);
          volume.connect(pan);
          pan.connect(gain);
        } else volume.connect(gain);
        osc.start(context.currentTime + 0.013 * (i + 1) + (side + 1) * 0.0191);
      }
      voices.push(gain.gain);
    }
    const low = context.createOscillator();
    low.setPeriodicWave(
      context.createPeriodicWave(new Float32Array(5), new Float32Array([0, 1, 0.32, 0.11, 0.03]))
    );
    low.frequency.value = 55;
    tuning.push(low.detune);
    bass = context.createGain();
    bass.gain.value = 0;
    low.connect(bass);
    bass.connect(master);
    low.start();
  }
  function drift() {
    if (!context || context.state !== 'running' || !enabled || !visible || document.hidden || disposed)
      return;
    const now = context.currentTime;
    const dt = Math.max(0, Math.min(0.4, now - lastTime));
    lastTime = now;
    const held = contact !== null;
    pressure += ((held ? 1 : 0) - pressure) * (1 - Math.exp(-dt / (held ? 0.48 : 1.53)));
    // Change the clock speed without resetting the chord or starting a new note.
    const duration = held ? now - since : 0;
    const target = Math.min(1, Math.max(0, (duration - 0.65) / 2.7));
    depth += (target - depth) * (1 - Math.exp(-dt / (held ? 0.47 : 0.79)));
    const elapsed = Math.max(0, now - released);
    const bloomOut = elapsed < 3 ? tail * (1 - Math.exp(-elapsed / 0.13)) * Math.exp(-elapsed / 0.82) : 0;
    const light = held ? elevation : 0;
    const sweep = Math.sin((2 * Math.PI * duration) / 4.7);
    const delta = dt * (1 - 0.66 * pressure - 0.17 * depth);
    motion += delta;
    phase = (phase + delta * 0.054) % 4;
    const low = 0.196 * pressure + depth * (0.063 + 0.025 * sweep) - 0.04 * light * openness;
    bass.gain.setTargetAtTime(Math.max(0, low), now, held ? 0.16 : 0.26);
    const bloom = Math.max(0, pressure - 0.35) / 0.65;
    openness += (bloom - openness) * (1 - Math.exp(-dt / (held ? 1.12 : 0.45)));
    const sway = 0.21 * Math.sin(now * 1.14) * openness;
    room.pan?.pan.setTargetAtTime(sway + (held ? position * 0.49 : 0) * pressure, now, 0.14);
    room.presence.gain.setTargetAtTime(7 * light * pressure + 3 * bloomOut, now, 0.14);
    room.send.gain.setTargetAtTime(0.65 * openness + 0.16 * depth + 0.4 * bloomOut, now, 0.18);
    for (const cents of tuning)
      cents.setTargetAtTime(-75 * pressure - 96 * depth + 49 * bloomOut, now, held ? 0.23 : 0.16);
    const voicing = [
      [0.268, 0.151, 0.02, 0.062, 0.105, 0.093, 0.052, 0.022, 0.019],
      [0.073, 0.069, 0.203, 0.146, 0.043, 0.088, 0.071, 0.024, 0.004],
      [0.126, 0.228, 0.039, 0.037, 0.13, 0.032, 0.066, 0.049, 0.028],
      [0.191, 0.109, 0.115, 0.134, 0.045, 0.112, 0.021, 0.033, 0.016],
    ];
    const chord = Math.floor(phase);
    const blend = Math.sin(((phase - chord) * Math.PI) / 2) ** 2;
    const sum = voicing[chord],
      next = voicing[(chord + 1) % voicing.length];
    voices.forEach((value, i) => {
      const base = sum[i] + (next[i] - sum[i]) * blend;
      const shifted = base + pressure * (next[i] - base) * 0.74;
      const expression = 0.91 + 0.105 * Math.sin(motion * (0.23 + 0.065 * i) + i * 2.7);
      const lift = i >= 6 ? openness * [0.046, 0.028, 0.022][i - 6] : 0;
      // Resolve the held chord into its open fifth on release. Only the upper
      // layers get the swell, so returning to rest never doubles the sub-bass.
      const resolve = [0, 0, 0, 0.088, 0.012, 0, 0.124, 0, 0.073][i] * bloomOut;
      const widening = i >= 4 ? 1 + 0.31 * depth * Math.sin(1.38 * duration + i * 0.8) : 1;
      value.setTargetAtTime(((shifted + lift) * widening + resolve) * expression, now, 0.105);
    });
    const drift = 0.65 * Math.sin(motion * 0.33) + 0.35 * Math.sin(motion * 0.718 + 1.5);
    shade.frequency.setTargetAtTime(930 + 152 * drift - 493 * pressure, now, 0.14);
    sides.gain.setTargetAtTime(0.44 + 0.047 * drift + 0.176 * pressure, now, 0.16);
    bed.playbackRate.setTargetAtTime(
      0.99 + 0.018 * drift - 0.29 * pressure - 0.17 * depth + 0.135 * bloomOut,
      now,
      0.13
    );
  }
  async function sync() {
    if (!context || disposed) return;
    clearTimeout(closeTimer);
    clearInterval(driftTimer);
    const audible = () => enabled && visible && !document.hidden && !disposed;
    if (audible()) {
      if (context.state !== 'running') await context.resume();
      if (!audible()) return;
      lastTime = context.currentTime;
      drift();
      clearInterval(driftTimer);
      driftTimer = setInterval(drift, 84);
      master.gain.setTargetAtTime(gain(), context.currentTime, 0.62);
    } else {
      contact = null;
      pressure = 0;
      openness = 0;
      depth = 0;
      tail = 0;
      position = 0;
      master.gain.setTargetAtTime(0, context.currentTime, 0.035);
      const suspend = () => {
        if (!audible() && !disposed) context.suspend().catch(() => {});
      };
      if (document.hidden) suspend();
      else closeTimer = setTimeout(suspend, 220);
    }
  }
  function failed() {
    if (disposed) return;
    enabled = false;
    if (context) context.suspend().catch(() => {});
    setLabel();
    label.textContent = translate('Sound unavailable', 'Звук недоступен');
    button.setAttribute('aria-label', label.textContent);
  }
  on(button, 'click', async () => {
    try {
      if (!context) construct();
      enabled = !enabled;
      setLabel();
      await sync();
      if (!enabled) {
        contact = null;
        pressure = 0;
      }
    } catch {
      failed();
    }
  });
  function beginContact(id) {
    contact = id;
    since = context.currentTime;
    tail = 0;
    pressure = Math.max(0.08, pressure);
    drift();
  }
  function finishContact(id, release) {
    if (contact !== id) return;
    contact = null;
    if (release) {
      released = context.currentTime;
      tail = Math.min(1, Math.max(0, (released - since - 0.18) / 1.23));
    }
    drift();
  }
  on(surface, 'ring-key', (e) => {
    if (!enabled || !context) return;
    if (e.detail === 'down' && contact === null) {
      position = elevation = 0;
      beginContact('space');
    } else if (e.detail !== 'down') finishContact('space', e.detail === 'up');
  });
  const targets = [surface, ...document.querySelectorAll('.site-head .brand,.hero [data-download]')];
  for (const node of targets) {
    const locate = (e) => {
      if (contact !== e.pointerId) return;
      const bounds = node.getBoundingClientRect();
      elevation = Math.max(-1, Math.min(1, 1 - (2 * (e.clientY - bounds.top)) / Math.max(1, bounds.height)));
      position = Math.min(1, Math.max(-1, (2 * (e.clientX - bounds.left)) / Math.max(1, bounds.width) - 1));
    };
    // A quick swipe scrolls as usual. After a deliberate hold keep the drag on the sound.
    node.addEventListener(
      'touchmove',
      (event) => {
        if (!enabled || !context || contact === null || event.touches.length !== 1) return;
        if (context.currentTime - since > 0.19 && event.cancelable) event.preventDefault();
      },
      { passive: false, signal: scope.signal }
    );
    on(node, 'pointermove', locate);
    on(node, 'pointerdown', (e) => {
      if (!enabled || contact !== null || e.button !== 0 || !e.isPrimary || !context) return;
      beginContact(e.pointerId);
      locate(e);
      node.setPointerCapture(e.pointerId);
    });
    const endGesture = (e) => finishContact(e.pointerId, e.type === 'pointerup');
    on(node, 'pointerup', endGesture);
    on(node, 'pointercancel', endGesture);
    on(node, 'lostpointercapture', endGesture);
  }
  on(window, 'blur', () => {
    contact = null;
  });
  on(document, 'visibilitychange', () => sync().catch(failed));
  on(document, 'site-language', setLabel);
  const view = new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    sync().catch(failed);
  }, viewOptions);
  view.observe(surface);
  function destroy() {
    if (disposed) return;
    disposed = true;
    enabled = false;
    scope.abort();
    view.disconnect();
    clearTimeout(closeTimer);
    clearInterval(driftTimer);
    if (dock.isConnected) {
      dock.before(button);
      dock.remove();
    }
    if (!context) return;
    const current = context;
    master.gain.setTargetAtTime(0, current.currentTime, 0.02);
    setTimeout(() => current.close().catch(() => {}), 115);
  }
  on(window, 'pagehide', () => {
    enabled = false;
    setLabel();
    sync().catch(failed);
  });
  return destroy;
}
