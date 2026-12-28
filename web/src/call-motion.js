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
  // A louder syllable opens the outer weave without moving the avatar.
  // Leave the resting silhouette and the reduced-motion frame unchanged.
  const breadth = 1 + 0.15 * amplitude;
  ctx.lineWidth = Math.max(0.82, Math.min(1.7, 1.05 / scale));
  // A small number of translucent strokes still needs an edge that can
  // be seen against both a resting portrait and a live camera strip.
  const opacity = (lines === 12 ? 0.22 : 0.15) + amplitude * 0.15;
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
      ctx.lineTo(circle[k] * radius * breadth, circle[k + 1] * radius * breadth);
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
    state &&
    state.profile &&
    !state.view.inert &&
    !state.view.classList.contains('rtc-visible') &&
    !state.view.classList.contains('rtc-muted');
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
    reset(view) {
      const state = byTile.get(view);
      if (!state) return;
      state.dirty = true;
      state.last = -Infinity;
      state.level = state.amplitude = 0;
      if (available(state)) schedule();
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

// A gesture follows the finger without easing. After release the remaining
// distance is critically damped. All samples use seconds and CSS pixels.
function sheetSpring(distance, velocity) {
  const rate = 28;
  const speed = Math.max(-rate * distance, Math.min(1300, velocity * 1000));
  const result = [];
  for (let i = 0; i <= 16; i++) {
    const t = i * 0.016;
    const dy = (distance + (speed + rate * distance) * t) * Math.exp(-rate * t);
    result.push({ transform: 'translateY(' + (i === 16 ? 0 : dy) + 'px)' });
  }
  return result;
}

// Chromium can suppress the compatibility click after a swipe. Take a
// complete touch on a navigation button at touchend and cancel its duplicate
// click. Microphone, camera and hangup always keep the native activation path.
function bindCallNavigationTap(button, events = {}) {
  let tap;
  const reset = () => {
    tap = null;
  };
  const passive = { ...events, passive: true };
  button.addEventListener(
    'touchstart',
    (event) => {
      tap = event.touches.length === 1 ? event.touches[0] : null;
    },
    passive
  );
  const withinTap = (point) =>
    tap &&
    point &&
    tap.identifier === point.identifier &&
    Math.hypot(point.clientX - tap.clientX, point.clientY - tap.clientY) <= 12;
  button.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length !== 1 || !withinTap(event.touches[0])) reset();
    },
    passive
  );
  button.addEventListener('touchcancel', reset, passive);
  button.addEventListener('contextmenu', reset, passive);
  button.addEventListener(
    'touchend',
    (event) => {
      const end = event.changedTouches[0];
      const same = withinTap(end);
      reset();
      if (
        !same ||
        event.touches.length ||
        event.defaultPrevented ||
        button.disabled ||
        button.closest('[hidden], [inert]') ||
        !button.contains(document.elementFromPoint(end.clientX, end.clientY))
      )
        return;
      // Keep the same tap from reaching the newly exposed controls.
      event.preventDefault();
      button.click();
    },
    { ...events, passive: false }
  );
}

function callSheetMotion(host, shade, events) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const slides = new Map();
  let active = null,
    leaving = null,
    gesture = null,
    heightAnimation,
    finalize;
  const glide = 'cubic-bezier(.18,.79,.24,1)';
  function cancel(el) {
    const prior = slides.get(el);
    if (!prior) return;
    prior.onfinish = null;
    prior.oncancel = null;
    prior.cancel();
    slides.delete(el);
  }
  function play(el, frames, duration, easing = glide, end) {
    cancel(el);
    if (!el.animate || reduced.matches || document.hidden) {
      end?.();
      return;
    }
    const animation = el.animate(frames, { duration, easing });
    slides.set(el, animation);
    // An interrupted WebView transition can be cancelled by the renderer
    // itself. Release the shade on either terminal event. Our own reversals
    // detach both handlers above and keep the replacement sheet alive.
    const finish = () => {
      if (slides.get(el) !== animation) return;
      slides.delete(el);
      end?.();
    };
    animation.onfinish = finish;
    animation.oncancel = finish;
  }
  function clearGesture() {
    if (!gesture) return;
    gesture.sheet.style.removeProperty('transform');
    shade.style.removeProperty('opacity');
    gesture = null;
  }
  function complete() {
    if (!leaving) return;
    cancel(leaving);
    heightAnimation?.cancel();
    heightAnimation = null;
    delete leaving.dataset.dismissing;
    leaving = null;
    if (!active) shade.hidden = true;
  }
  function enter(next) {
    const previous = active;
    if (next === previous) return;
    const phone = host.clientWidth <= 620 && host.clientHeight > 485;
    const returning = next && leaving === next;
    const moving = returning ? next : next ? null : previous;
    const mayReverse = moving && phone && slides.has(moving);
    // A close or a new open can arrive in the middle of settling.
    // Read the current offset before cancelling the previous effect.
    let start = gesture?.offset || 0;
    const velocity = gesture?.velocity;
    const opacity = shade.hidden ? 0 : Number(getComputedStyle(shade).opacity);
    if (mayReverse) {
      moving.dataset.dismissing = '';
      start = Math.max(0, moving.getBoundingClientRect().bottom - host.getBoundingClientRect().bottom);
    }
    clearGesture();
    cancelAnimationFrame(finalize);
    complete();
    active = next;
    if (next) {
      host.classList.toggle('rtc-sheet-phone', phone);
      shade.hidden = false;
      const offset = returning ? start : next.offsetHeight + 6;
      const frames = phone
        ? [{ transform: 'translateY(' + offset + 'px)' }, { transform: 'translateY(0)' }]
        : [
            { transform: 'translateY(-8px)', opacity: 0.4 },
            { transform: 'translateY(0)', opacity: 1 },
          ];
      play(shade, [{ opacity }, { opacity: 1 }], 175, 'ease-out');
      play(next, frames, phone ? 257 : 163, 'cubic-bezier(.18,.67,.23,1)');
    } else if (previous) {
      previous.dataset.dismissing = '';
      previous.inert = true;
      leaving = previous;
      const height = previous.offsetHeight;
      const duration = phone ? Math.max(82, 196 * (1 - start / Math.max(1, height))) : 150;
      // Match the first slope of the exit to the finger's release speed.
      const slope = ((velocity || 0) * duration) / Math.max(1, height + 6 - start);
      const launch = velocity == null ? 0.08 : Math.min(0.9, Math.max(0, 0.34 * slope));
      const exit = 'cubic-bezier(.34,' + launch + ',.51,.96)';
      const frames = phone
        ? [{ transform: 'translateY(' + start + 'px)' }, { transform: 'translateY(' + (height + 6) + 'px)' }]
        : [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-9px)' }];
      play(shade, [{ opacity }, { opacity: 0 }], duration, velocity == null ? 'ease-in' : exit);
      play(previous, frames, duration, exit, complete);
    }
  }
  // One measured change per page switch, never a layout read per frame.
  // Limit interpolation to the isolated panel so remote video stays put.
  function beginChange(panel) {
    if (reduced.matches || panel !== active || panel.hidden || gesture || document.hidden) return;
    const oldHeight = panel.getBoundingClientRect().height;
    const page = () => panel.querySelector('[data-section]:not([hidden])');
    const previousPage = page();
    heightAnimation?.cancel();
    heightAnimation = null;
    cancelAnimationFrame(finalize);
    finalize = requestAnimationFrame(() => {
      if (panel.hidden || panel !== active || !panel.animate || reduced.matches || gesture) return;
      const nextHeight = panel.getBoundingClientRect().height;
      const nextPage = page();
      const duration = 224,
        ease = 'cubic-bezier(.27,.47,.23,1)';
      const delta = oldHeight - nextHeight;
      if (nextPage && nextPage !== previousPage) {
        // Keep the title and rows attached to the same edge throughout
        // the size change, including an immediate reversal.
        play(nextPage, [{ opacity: 0.36 }, { opacity: 1 }], duration, ease);
        const title = panel.querySelector('header b');
        if (title) play(title, [{ opacity: 0.48 }, { opacity: 1 }], duration, ease);
      }
      if (Math.abs(delta) < 1) return;
      const animation = panel.animate([{ height: oldHeight + 'px' }, { height: nextHeight + 'px' }], {
        duration,
        easing: ease,
      });
      heightAnimation = animation;
      animation.onfinish = () => {
        if (heightAnimation === animation) heightAnimation = null;
      };
    });
  }
  function press(event) {
    if (
      !active ||
      gesture ||
      !event.isPrimary ||
      event.pointerType !== 'touch' ||
      event.target.closest('button,input') ||
      !host.classList.contains('rtc-sheet-phone')
    )
      return;
    const header = event.currentTarget;
    if (!active.contains(header)) return;
    const sheet = active;
    // Pin the rendered frame immediately. A tap or hold can then resume the
    // same timelines, including the velocity of an interrupted return.
    for (const animation of [slides.get(sheet), slides.get(shade), heightAnimation]) {
      if (animation?.playState !== 'running') continue;
      const time = animation.currentTime;
      animation.pause();
      animation.currentTime = time;
    }
    const rect = sheet.getBoundingClientRect();
    const offset = Math.max(0, rect.bottom - host.getBoundingClientRect().bottom);
    gesture = {
      id: event.pointerId,
      sheet,
      start: event.clientY,
      x: event.clientX,
      height: rect.height,
      origin: offset,
      opacity: Number(getComputedStyle(shade).opacity),
      offset,
      samples: [[event.timeStamp, event.clientY]],
    };
    header.setPointerCapture(event.pointerId);
  }
  function move(event) {
    const g = gesture;
    if (g?.id !== event.pointerId) return;
    const dy = event.clientY - g.start;
    if (!g.moved) {
      if (Math.abs(dy) < 5 || Math.abs(dy) < Math.abs(event.clientX - g.x)) return;
      g.moved = true;
      cancel(g.sheet);
      cancel(shade);
    }
    const offset = Math.min(g.height, Math.max(0, g.origin + dy));
    g.samples.push([event.timeStamp, event.clientY]);
    while (g.samples.length > 2 && event.timeStamp - g.samples[0][0] > 80) g.samples.shift();
    g.offset = offset;
    g.sheet.style.transform = 'translateY(' + offset + 'px)';
    // Entrance and return fade at different rates. Interpolate from the
    // captured shade in both directions so the first move cannot flash.
    const opacity =
      offset < g.origin
        ? 1 - ((1 - g.opacity) * offset) / g.origin
        : (g.opacity * (g.height - offset)) / Math.max(1, g.height - g.origin);
    shade.style.opacity = String(opacity);
  }
  function release(event) {
    if (event.type === 'lostpointercapture' && event.target !== event.currentTarget) return;
    const g = gesture;
    if (g?.id !== event.pointerId) return;
    const up = event.type === 'pointerup';
    if (up) move(event);
    const [when, y] = g.samples[0];
    const elapsed = event.timeStamp - when;
    const speed = up && elapsed >= 10 && elapsed <= 130 ? (event.clientY - y) / elapsed : 0;
    const travel = g.offset - g.origin;
    if (up && travel > 18 && speed > -0.5 && (travel > (g.height - g.origin) * 0.3 || speed > 0.8)) {
      g.velocity = speed;
      shade.click();
      return;
    }
    const opacity = Number(shade.style.opacity);
    clearGesture();
    for (const animation of [slides.get(g.sheet), slides.get(shade), heightAnimation]) {
      if (animation?.playState === 'paused') animation.play();
    }
    if (!g.moved || g.offset < 1) return;
    play(g.sheet, sheetSpring(g.offset, speed), 256, 'linear');
    play(shade, [{ opacity }, { opacity: 1 }], 185);
  }
  for (const button of host.querySelectorAll(
    'aside header :is([data-rtc=dismiss],[data-watch=dismiss],[data-ballot=dismiss],[data-meeting=done])'
  ))
    bindCallNavigationTap(button, events);
  for (const header of host.querySelectorAll('aside header')) {
    header.addEventListener('pointerdown', press, events);
    header.addEventListener('pointermove', move, events);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      header.addEventListener(name, release, events);
  }
  function settle() {
    cancelAnimationFrame(finalize);
    clearGesture();
    for (const el of slides.keys()) cancel(el);
    heightAnimation?.cancel();
    heightAnimation = null;
    complete();
  }
  reduced.addEventListener('change', settle, events);
  window.addEventListener(
    'resize',
    () => {
      if (!active && !leaving) return;
      settle();
      host.classList.toggle('rtc-sheet-phone', host.clientWidth <= 620 && host.clientHeight > 485);
    },
    events
  );
  document.addEventListener('visibilitychange', settle, events);
  events.signal.addEventListener('abort', settle, { once: true });
  return { enter, beginChange };
}

// Keep the room under the finger until the user lets go. All motion
// stays on the existing surface so video and audio stay attached.
function callMinimizeGesture(host, shrink, allowed, events) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let touch,
    settling,
    released = 0;
  const pose = (offset) => ({
    translate: '0px ' + offset + 'px',
    scale: String(1 - Math.min(0.055, offset * 0.00042)),
  });
  function reset() {
    touch = null;
    settling?.cancel();
    settling = null;
    host.style.removeProperty('translate');
    host.style.removeProperty('scale');
  }
  function finish(event) {
    // Implicit capture on a child transfers to the room on the first
    // drag. Only losing the room's own capture ends this gesture.
    if (event.type === 'lostpointercapture' && event.target !== event.currentTarget) return;
    if (!touch || event.pointerId !== touch.id) return;
    const { y, x, offset, threshold, velocity, last, dragging } = touch;
    const dx = Math.abs(event.clientX - x),
      dy = event.clientY - y;
    const speed = event.timeStamp - last <= 90 ? velocity : 0;
    const complete =
      event.type === 'pointerup' &&
      dragging &&
      allowed() &&
      dy > dx * 1.35 &&
      speed > -0.45 &&
      (dy >= threshold || (dy >= 38 && speed > 0.68));
    reset();
    if (complete) {
      shrink.click();
    } else if (offset > 0 && !reduced.matches && !document.hidden && host.animate) {
      released = offset;
      settling = host.animate([pose(offset), pose(0)], {
        duration: 212,
        easing: 'cubic-bezier(.16,.76,.26,1)',
      });
      const current = settling;
      current.onfinish = () => {
        if (current === settling) settling = null;
      };
    }
  }
  host.addEventListener(
    'pointerdown',
    (e) => {
      if (touch) {
        reset();
        return;
      }
      if (
        !e.isPrimary ||
        e.pointerType !== 'touch' ||
        !allowed() ||
        !e.target.closest('.rtc-stage,.rtc-top') ||
        e.target.closest('button,input,select,aside,.rtc-shade,.rtc-casting,.rtc-screens')
      )
        return;
      const inherited = settling ? released * (1 - (settling.effect?.getComputedTiming()?.progress ?? 1)) : 0;
      reset();
      touch = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        last: e.timeStamp,
        previous: e.clientY,
        offset: inherited,
        origin: inherited,
        velocity: 0,
        threshold: Math.min(120, Math.max(78, host.clientHeight * 0.125)),
      };
      if (inherited) Object.assign(host.style, pose(inherited));
    },
    events
  );
  host.addEventListener(
    'pointermove',
    (e) => {
      if (!touch || e.pointerId !== touch.id) return;
      if (!allowed()) return reset();
      const dy = e.clientY - touch.y;
      if (!touch.dragging) {
        if (Math.hypot(e.clientX - touch.x, dy) < 7) return;
        if (dy <= 1.35 * Math.abs(e.clientX - touch.x) && !(touch.origin && dy < 0)) return reset();
        touch.dragging = true;
        if (host.hasPointerCapture && !host.hasPointerCapture(e.pointerId)) {
          try {
            host.setPointerCapture(e.pointerId);
          } catch {}
        }
      }
      const dt = e.timeStamp - touch.last;
      if (dt > 0) touch.velocity = (e.clientY - touch.previous) / dt;
      touch.last = e.timeStamp;
      touch.previous = e.clientY;
      const offset = Math.max(0, dy + touch.origin);
      touch.offset =
        offset > touch.threshold
          ? touch.threshold + Math.log1p((offset - touch.threshold) / 42) * 42
          : offset;
      if (!reduced.matches) Object.assign(host.style, pose(touch.offset));
    },
    events
  );
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
    host.addEventListener(name, finish, events);
  reduced.addEventListener('change', reset, events);
  window.addEventListener('resize', reset, events);
  document.addEventListener('visibilitychange', reset, events);
  events.signal.addEventListener('abort', reset, { once: true });
  return reset;
}
