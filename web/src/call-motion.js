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
