'use strict';

// Geometry is independent of audio and of the size of an individual call.
// Share the trigonometry tables between speakers without sharing their level.
const silkGeometry = new Map();

function silkCircle(points) {
  if (silkGeometry.has(points)) return silkGeometry.get(points);
  const circle = new Float32Array(points * 8);
  for (let i = 0; i < points; i++) {
    const a = (2 * Math.PI * i) / points;
    circle.set(
      [
        Math.cos(a),
        Math.sin(a),
        Math.sin(2 * a),
        Math.cos(2 * a),
        Math.cos(5 * a),
        Math.sin(5 * a),
        Math.cos(3 * a),
        Math.sin(3 * a),
      ],
      8 * i
    );
  }
  silkGeometry.set(points, circle);
  return circle;
}

// Raster density controls the number of distinguishable filaments. Small
// portraits keep the silhouette and stroke weight of the full-size artwork.
function silkProfile(width, ratio) {
  const size = Math.min(492, Math.max(112, Math.ceil(width * Math.min(2, ratio || 1))));
  const lines = size < 190 ? 12 : size < 310 ? 17 : size < 414 ? 22 : 26;
  const points = lines <= 12 ? 64 : lines <= 17 ? 80 : 110;
  const interval = width < 120 ? 50 : width < 240 ? 1000 / 30 : 1000 / 60;
  return { size, lines, points, interval };
}

function drawSilk(state) {
  const { canvas, profile, phase: t, amplitude } = state;
  const { size, lines, points } = profile;
  if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
  const ctx = state.context;
  if (!ctx) return;
  const scale = size / 328;
  ctx.setTransform(scale, 0, 0, scale, size / 2, size / 2);
  ctx.clearRect(-164, -164, 328, 328);
  const circle = silkCircle(points);
  const thirdSin = Math.sin(t) * amplitude * 11,
    thirdCos = Math.cos(t) * amplitude * 11;
  ctx.lineWidth = Math.max(0.82, Math.min(1.7, 1.05 / scale));
  // A small number of translucent strokes still needs an edge that can
  // be seen against both a resting portrait and a live camera strip.
  const opacity = 0.15 + amplitude * 0.15;
  for (let i = 0; i < lines; i++) {
    const q = i / lines,
      a = t + q * 3,
      b = q * 5 - t;
    const s = Math.sin(a) * 15,
      c = Math.cos(a) * 15,
      u = Math.sin(b) * 9,
      v = Math.cos(b) * 9;
    const edge = 4 * q * (1 - q);
    ctx.strokeStyle = 'rgba(190,201,255,' + opacity * (1.17 - 0.26 * edge) + ')';
    ctx.beginPath();
    for (let k = 0; k < circle.length; k += 8) {
      const radius =
        84 +
        q * 9 +
        circle[k + 2] * c +
        circle[k + 3] * s +
        circle[k + 4] * v -
        circle[k + 5] * u +
        circle[k + 6] * thirdSin +
        circle[k + 7] * thirdCos;
      ctx.lineTo(circle[k] * radius, circle[k + 1] * radius);
    }
    ctx.closePath();
    ctx.stroke();
  }
}

function voiceSilk(host) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const states = new Map();
  const byTile = new WeakMap();
  const visible = new Set();
  let frame = 0,
    collapsed = false,
    covered = false,
    ended = false;
  const available = (state) =>
    state && state.profile && !state.view.inert && !state.view.classList.contains('rtc-visible');
  function schedule() {
    if (!frame && !ended && !collapsed && !covered && !document.hidden && visible.size)
      frame = requestAnimationFrame(paint);
  }
  function paint(now) {
    frame = 0;
    if (ended || collapsed || document.hidden || !host.isConnected) return;
    const still = reduced.matches;
    for (const canvas of visible) {
      const state = states.get(canvas);
      if (!available(state)) continue;
      const active = !still && state.level > 0;
      if (!state.dirty && !active) continue;
      const elapsed = now - state.last;
      if (!state.dirty && elapsed + 1 < state.profile.interval) {
        schedule();
        continue;
      }
      const dt = Math.max(0.001, Math.min(0.075, elapsed * 0.001));
      state.last = now;
      state.dirty = false;
      // The audio meter already provides the release envelope. Smooth the
      // attack, not the audio track, and hold the last phase during silence.
      state.amplitude = active
        ? state.amplitude + (state.level - state.amplitude) * (1 - Math.exp(-dt / 0.045))
        : 0;
      if (active) {
        state.phase += dt * (0.7 + state.amplitude * 1.6);
        schedule();
      }
      drawSilk(state);
    }
  }
  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const state of states.values()) {
      state.dirty = true;
      state.last = -Infinity;
    }
    schedule();
  }
  function sizeFor(canvas, width) {
    const state = states.get(canvas);
    if (!state || !width) return;
    const next = silkProfile(width, devicePixelRatio);
    const previous = state.profile;
    if (next.size === previous?.size && next.interval === previous?.interval) return;
    state.profile = next;
    state.dirty = true;
    schedule();
  }
  const sizes = window.ResizeObserver
    ? new ResizeObserver((entries) => {
        for (const entry of entries) sizeFor(entry.target, entry.contentRect.width);
      })
    : null;
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      const state = states.get(target);
      if (!isIntersecting || !state || !target.isConnected) {
        visible.delete(target);
        continue;
      }
      visible.add(target);
      if (!state.profile || !sizes) sizeFor(target, boundingClientRect.width);
      state.dirty = true;
      state.last = -Infinity;
    }
    schedule();
  });
  document.addEventListener('visibilitychange', refresh);
  reduced.addEventListener('change', refresh);
  return {
    add(avatar) {
      const view = avatar.closest('.rtc-tile');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      canvas.className = 'rtc-voice';
      canvas.setAttribute('aria-hidden', 'true');
      const state = {
        view,
        canvas,
        context: canvas.getContext('2d'),
        level: 0,
        amplitude: 0,
        phase: 0,
        last: -Infinity,
        dirty: true,
      };
      states.set(canvas, state);
      byTile.set(view, state);
      avatar.before(canvas);
      sizes?.observe(canvas);
      observer.observe(canvas);
    },
    level(view, value) {
      const state = byTile.get(view);
      if (!state) return;
      const next = value > 0.06 ? value : 0;
      if (next === state.level) return;
      const crossed = (state.level === 0) !== (next === 0);
      state.level = next;
      if (crossed) state.dirty = true;
      if (!reduced.matches && !covered && visible.has(state.canvas) && available(state)) schedule();
    },
    remove(view) {
      const state = byTile.get(view);
      if (!state) return;
      sizes?.unobserve(state.canvas);
      observer.unobserve(state.canvas);
      states.delete(state.canvas);
      visible.delete(state.canvas);
      byTile.delete(view);
    },
    refresh,
    cover(value) {
      if (covered === value) return;
      covered = value;
      if (covered) {
        cancelAnimationFrame(frame);
        frame = 0;
      } else refresh();
    },
    collapse(value) {
      if (collapsed === value) return;
      collapsed = value;
      refresh();
    },
    destroy() {
      ended = true;
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      observer.disconnect();
      visible.clear();
      states.clear();
      reduced.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
    },
  };
}

// Preserve media nodes and their decoders on each layout change. Measure the
// existing tiles once, then animate only transforms from the old visual boxes.
function callLayoutMotion(stage) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const animations = new Map();
  let first,
    pending = 0,
    mode = 'grid',
    target = null;
  function stop() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    first = null;
    target = null;
    mode = 'grid';
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
  }
  function boxes() {
    const result = new Map();
    for (const view of stage.querySelectorAll('.rtc-tile:not([inert])')) {
      const rect = view.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      result.set(view, {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        w: rect.width,
        h: rect.height,
      });
    }
    return result;
  }
  function move(el, frames, duration) {
    if (!el.animate) return;
    const animation = el.animate(frames, { duration, easing: 'cubic-bezier(.17,.79,.24,1)' });
    animations.set(el, animation);
    animation.onfinish = () => {
      if (animations.get(el) === animation) animations.delete(el);
    };
  }
  function finish() {
    pending = 0;
    const from = first,
      kind = mode,
      selected = target;
    first = null;
    mode = 'grid';
    target = null;
    if (!from?.size || !stage.isConnected || document.hidden || reduced.matches) return;
    const last = boxes();
    for (const [view, to] of last) {
      const start = from.get(view);
      if (!start) {
        move(view, [{ opacity: 0.08 }, { opacity: 1 }], kind === 'switch' ? 170 : 145);
        continue;
      }
      if (kind !== 'grid' && view !== selected) continue;
      const dx = start.x - to.x,
        dy = start.y - to.y;
      const width = start.w / to.w,
        height = start.h / to.h;
      if (Math.abs(dx) + Math.abs(dy) < 1 && Math.abs(width - 1) + Math.abs(height - 1) < 0.01) continue;
      const isScreen = view.classList.contains('rtc-casting');
      const fit = isScreen ? Math.max(0.35, Math.min(2.5, width)) : Math.min(width, height);
      const scale = kind === 'grid' ? Math.max(0.82, Math.min(1.13, fit)) : fit;
      // Do not stretch faces, change the text aspect or keep a departing
      // image alive. Only the chosen tile crosses the stage.
      const distance = kind === 'grid' ? 0.32 : 1;
      const transform = 'translate3d(' + dx * distance + 'px,' + dy * distance + 'px,0) scale(' + scale + ')';
      move(
        view,
        [
          { transform, opacity: kind === 'grid' ? 0.68 : 1 },
          { transform: 'none', opacity: 1 },
        ],
        kind === 'enter' ? 248 : 212
      );
    }
  }
  function before(kind = 'grid', view = null) {
    if (document.hidden || reduced.matches || !stage.isConnected) return;
    if (first) {
      if (kind !== 'grid') {
        mode = kind;
        target = view;
      }
      return;
    }
    first = boxes();
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    mode = kind;
    target = view;
    pending = requestAnimationFrame(finish);
  }
  reduced.addEventListener('change', stop);
  return {
    before,
    stop,
    destroy() {
      stop();
      reduced.removeEventListener('change', stop);
    },
  };
}
// A shared screen is a live surface. Move the actual video, never a bitmap
// copy. Zoom, pan and rotation stay local and never change what is sent.
function presentationViewer(stage, glyph, select) {
  const toolbar = document.createElement('div'),
    choices = document.createElement('div');
  toolbar.className = 'rtc-zoom';
  choices.className = 'rtc-presenters';
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', tr('Screen zoom'));
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', tr('Shared screens'));
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let tile, video, active;
  let scale = 1,
    angle = 0,
    x = 0,
    y = 0,
    geometry,
    animation;
  const fingers = new Map();
  let gesture,
    lastTap,
    lastFinger = -Infinity;
  function action(key, name, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = tr(name);
    button.setAttribute('aria-label', button.title);
    button.className = 'rtc-zoom-' + key;
    button.innerHTML = key === 'reset' ? '1×' : glyph(key);
    button.onclick = handler;
    toolbar.append(button);
    return button;
  }
  const smaller = action('minus', 'Zoom out', () => zoom(scale / 1.5));
  const reset = action('reset', 'Fit to window', () => zoom(1));
  const larger = action('plus', 'Zoom in', () => zoom(scale * 1.5));
  action('rotate', 'Rotate view', () => {
    stopGesture();
    angle += 90;
    scale = 1;
    x = y = 0;
    measure();
    render(true);
  });
  const clamp = (n, limit) => Math.max(-limit, Math.min(limit, n));
  function measure() {
    if (!video) return;
    const rect = tile.getBoundingClientRect();
    const width = tile.clientWidth,
      height = tile.clientHeight - 2 * toolbar.offsetHeight;
    if (!width || height < 1) {
      geometry = null;
      return;
    }
    const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    const w = Math.min(width, height * aspect),
      h = w / aspect;
    const portrait = angle % 180 !== 0;
    const correction = portrait ? Math.min(width / h, height / w) : 1;
    geometry = {
      left: rect.left + rect.width / 2,
      top: rect.top + rect.height / 2,
      width,
      height,
      correction,
      imageW: (portrait ? h : w) * correction,
      imageH: (portrait ? w : h) * correction,
    };
  }
  function render(animated = false) {
    if (!geometry || !video) return;
    const { width, height, imageW, imageH, correction } = geometry;
    x = clamp(x, Math.max(0, (imageW * scale - width) / 2));
    y = clamp(y, Math.max(0, (imageH * scale - height) / 2));
    const transform =
      'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + angle + 'deg) scale(' + scale * correction + ')';
    const old = video.style.transform;
    // During a gesture only the video layer changes.
    if (old !== transform) {
      const from = animation ? getComputedStyle(video).transform : old;
      animation?.cancel();
      animation = null;
      video.style.transform = transform;
      if (animated && from && from !== 'none' && !motion.matches && video.animate) {
        const current = video.animate([{ transform: from }, { transform }], {
          duration: 190,
          easing: 'cubic-bezier(.16,.88,.25,1)',
        });
        animation = current;
        current.onfinish = () => {
          if (animation === current) animation = null;
        };
      }
    }
    const label = Number(scale.toFixed(2)).toLocaleString(lang) + '×';
    if (reset.textContent !== label) reset.textContent = label;
    reset.setAttribute('aria-label', tr('Fit to window') + ' · ' + label);
    smaller.disabled = scale <= 1;
    larger.disabled = scale >= 5;
    tile.classList.toggle('rtc-magnified', scale > 1);
  }
  function zoom(target, dx = 0, dy = 0) {
    if (!video) return;
    stopGesture();
    measure();
    const next = Math.max(1, Math.min(5, target));
    x = dx + ((x - dx) * next) / scale;
    y = dy + ((y - dy) * next) / scale;
    scale = next;
    render(true);
  }
  function pointers() {
    const [a, b] = fingers.values();
    return {
      cx: b ? (a.x + b.x) / 2 : a.x,
      cy: b ? (a.y + b.y) / 2 : a.y,
      d: b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 1,
    };
  }
  function start() {
    gesture = { ...pointers(), scale, x, y, moved: false, pinch: fingers.size > 1 };
  }
  function stopGesture() {
    fingers.clear();
    gesture = null;
    lastTap = null;
  }
  function press(event) {
    if (event.button !== 0 || event.target.closest('button') || fingers.size >= 2) return;
    measure();
    if (!geometry) return;
    if (event.pointerType === 'mouse' && scale === 1) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    tile.setPointerCapture?.(event.pointerId);
    start();
    if (gesture.pinch) lastTap = null;
  }
  function drag(event) {
    if (!fingers.has(event.pointerId) || !gesture || !geometry) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { cx, cy, d } = pointers(),
      initial = gesture;
    if (!initial.pinch && !initial.moved && Math.hypot(cx - initial.cx, cy - initial.cy) < 5) return;
    initial.moved = true;
    const ratio = d / initial.d;
    scale = Math.max(1, Math.min(5, initial.scale * ratio));
    x = cx - geometry.left + ((initial.x - initial.cx + geometry.left) * scale) / initial.scale;
    y = cy - geometry.top + ((initial.y - initial.cy + geometry.top) * scale) / initial.scale;
    render();
  }
  function lift(event) {
    if (!fingers.delete(event.pointerId)) return;
    if (fingers.size) {
      start();
      gesture.moved = true;
      return;
    }
    const tap = gesture && !gesture.pinch && !gesture.moved && event.type === 'pointerup';
    gesture = null;
    if (event.pointerType !== 'mouse') lastFinger = event.timeStamp;
    if (tap && geometry && event.pointerType !== 'mouse') {
      const point = { x: event.clientX, y: event.clientY, t: event.timeStamp };
      if (lastTap && point.t - lastTap.t < 320 && Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < 36) {
        zoom(scale > 1 ? 1 : 2.25, point.x - geometry.left, point.y - geometry.top);
      } else lastTap = point;
    } else lastTap = null;
  }
  function keys(event) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.target.closest('input')) return;
    const k = event.key;
    if (k === '+' || k === '=') zoom(scale * 1.5);
    else if (k === '-') zoom(scale / 1.5);
    else if (k === '0') zoom(1);
    else if (scale > 1 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
      x += k === 'ArrowLeft' ? 42 : k === 'ArrowRight' ? -42 : 0;
      y += k === 'ArrowUp' ? 42 : k === 'ArrowDown' ? -42 : 0;
      render(true);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function resize() {
    stopGesture();
    measure();
    render();
  }
  const observer = window.ResizeObserver ? new ResizeObserver(resize) : null;
  function close() {
    active?.abort();
    observer?.disconnect();
    animation?.cancel();
    animation = null;
    stopGesture();
    if (video) video.style.removeProperty('transform');
    tile?.classList.remove('rtc-magnified', 'rtc-reading-screen');
    toolbar.remove();
    choices.remove();
    delete choices.dataset.list;
    scale = 1;
    angle = 0;
    x = y = 0;
    geometry = null;
    tile = video = active = null;
  }
  function refresh() {
    if (!tile) return;
    const items = [...stage.querySelectorAll('.rtc-screens .rtc-tile.rtc-casting')];
    const current = choices.contains(document.activeElement);
    const signature = JSON.stringify(
      items.map((item) => [item.dataset.peer, item === tile, item.dataset.title])
    );
    if (signature === choices.dataset.list) return;
    choices.dataset.list = signature;
    choices.replaceChildren();
    for (const item of items) {
      const label = item.dataset.title;
      const element = document.createElement(items.length > 1 ? 'button' : 'strong');
      element.textContent = label;
      element.title = label;
      if (items.length > 1) {
        element.type = 'button';
        element.setAttribute('aria-pressed', String(item === tile));
        element.onclick = () => {
          if (item !== tile) select(item);
          choices.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
        };
      }
      choices.append(element);
    }
    const selected = choices.querySelector('[aria-pressed=true]');
    if (selected) {
      choices.scrollLeft = Math.max(0, selected.offsetLeft + selected.offsetWidth - choices.clientWidth);
      if (current) selected.focus({ preventScroll: true });
    }
  }
  function open(next) {
    if (next === tile) {
      refresh();
      return;
    }
    close();
    if (!next?.parentElement?.classList.contains('rtc-screens')) return;
    tile = next;
    tile.classList.add('rtc-reading-screen');
    video = tile.querySelector('video');
    active = new AbortController();
    const events = { signal: active.signal };
    tile.append(choices, toolbar);
    refresh();
    tile.addEventListener('pointerdown', press, events);
    tile.addEventListener('pointermove', drag, events);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
      tile.addEventListener(event, lift, events);
    tile.addEventListener(
      'dblclick',
      (e) => {
        if (
          !e.target.closest('video') ||
          e.sourceCapabilities?.firesTouchEvents ||
          e.timeStamp - lastFinger < 450
        )
          return;
        measure();
        if (geometry) zoom(scale > 1 ? 1 : 2.25, e.clientX - geometry.left, e.clientY - geometry.top);
      },
      events
    );
    tile.addEventListener(
      'wheel',
      (e) => {
        if (scale <= 1 || e.ctrlKey || !e.target.closest('video')) return;
        e.preventDefault();
        x -= e.deltaX;
        y -= e.deltaY;
        render();
      },
      { ...events, passive: false }
    );
    tile.addEventListener('keydown', keys, events);
    video.addEventListener('resize', resize, events);
    observer?.observe(tile);
    resize();
  }
  return { open, close, refresh };
}
