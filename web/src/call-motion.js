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
    if (ended || collapsed || covered || document.hidden || !host.isConnected) return;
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
      canvas.addEventListener('contextrestored', () => {
        if (!states.has(canvas)) return;
        state.context = canvas.getContext('2d');
        refresh();
      });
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
function sheetSpring(distance, velocity, frame = (y) => ({ transform: 'translateY(' + y + 'px)' })) {
  const rate = 28;
  const sign = distance < 0 ? -1 : 1;
  const travel = Math.abs(distance);
  const speed = Math.max(-rate * travel, Math.min(1300, sign * velocity * 1000));
  const result = [];
  for (let i = 0; i <= 16; i++) {
    const t = i * 0.016;
    const dy = (travel + (speed + rate * travel) * t) * Math.exp(-rate * t);
    result.push(frame(i === 16 ? 0 : sign * dy));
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
    reopen,
    gesture = null,
    heightAnimation,
    pending,
    finalize;
  const style = getComputedStyle(host);
  const glide = style.getPropertyValue('--ui-ease').trim() || 'cubic-bezier(.16,.88,.25,1)';
  const transition = parseFloat(style.getPropertyValue('--ui-transition')) || 240;
  const response = parseFloat(style.getPropertyValue('--ui-response')) || 160;
  const moving = () => !reduced.matches && !document.hidden && host.dataset.modality !== 'keyboard';
  const viewport = window.visualViewport;
  // Keep the waiting avatar centered above the open sheet. Move only the
  // portrait and its ring, so camera tracks and the grid never resize.
  function placeWaitingFace(height) {
    const stage = host.querySelector('.rtc-stage');
    if (!stage) return;
    if (!active || !host.classList.contains('rtc-sheet-phone')) {
      stage.style.removeProperty('--waiting-face');
      return;
    }
    const bounds = stage.getBoundingClientRect();
    const top = host.getBoundingClientRect().bottom - (height ?? active.offsetHeight);
    const visible = Math.max(0, Math.min(bounds.height, top - bounds.top));
    const offset = (visible - bounds.height) / 2;
    const scale = visible < 52 ? 0 : Math.min(1, visible / 199);
    stage.style.setProperty('--waiting-face', 'translateY(' + offset + 'px) scale(' + scale + ')');
  }
  function clearKeyboard(panel) {
    panel.style.removeProperty('--rtc-above-keyboard');
    panel.style.removeProperty('--rtc-keyboard-space');
    delete panel.dataset.keyboard;
  }
  // An on-screen keyboard can cover the layout viewport in a WebView.
  // Constrain the active form only. Never resize or scroll the live scene.
  function fitKeyboard() {
    if (!active || !viewport) return;
    const field = document.activeElement;
    const typing =
      active.contains(field) && field.matches('input[type=text],input[type=search],input[type=url]');
    if (!typing && !active.hasAttribute('data-keyboard')) return;
    const room = host.getBoundingClientRect();
    const top = Math.max(room.top, viewport.offsetTop);
    const bottom = Math.min(room.bottom, viewport.offsetTop + viewport.height);
    if (viewport.scale !== 1 || bottom <= top || (top <= room.top && bottom >= room.bottom))
      return clearKeyboard(active);
    active.dataset.keyboard = '';
    active.style.setProperty('--rtc-above-keyboard', room.bottom - bottom + 'px');
    active.style.setProperty('--rtc-keyboard-space', bottom - top + 'px');
    if (!typing) return;
    const input = field.getBoundingClientRect();
    const header = active.querySelector('header').getBoundingClientRect();
    if (input.top < header.bottom) active.scrollTop -= header.bottom - input.top + 4;
    else if (input.bottom > bottom) active.scrollTop += input.bottom - bottom + 4;
  }
  viewport?.addEventListener('resize', fitKeyboard, events);
  viewport?.addEventListener('scroll', fitKeyboard, events);
  host.addEventListener('focusin', fitKeyboard, events);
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
    if (!el.animate || !moving()) {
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
    cancelSizing(leaving);
    clearKeyboard(leaving);
    delete leaving.dataset.dismissing;
    delete shade.dataset.closing;
    shade.style.removeProperty('--sheet-bounds');
    reopen = null;
    leaving = null;
    if (!active) shade.hidden = true;
  }
  function enter(next, restore) {
    const previous = active;
    if (next === previous) return;
    if (previous && !next) previous.dataset.dismissing = '';
    const phone = host.clientWidth <= 620 && host.clientHeight > 485;
    const returning = next && leaving === next;
    const sheet = returning ? next : next ? null : previous;
    // A close or a new open can arrive in the middle of settling.
    // Read the current offset before cancelling the previous effect.
    let start = gesture?.offset || 0;
    const velocity = gesture?.velocity;
    const opacity = shade.hidden ? 0 : Number(getComputedStyle(shade).opacity);
    const pose = sheet && slides.has(sheet) ? getComputedStyle(sheet) : null;
    const current = pose && { opacity: pose.opacity, transform: pose.transform };
    const bounds = sheet?.getBoundingClientRect();
    const area = host.getBoundingClientRect();
    const inset = parseFloat(sheet?.style.getPropertyValue('--rtc-above-keyboard')) || 0;
    if (bounds && phone) start = Math.max(0, bounds.bottom - area.bottom + (returning ? 0 : inset));
    clearGesture();
    if (previous) cancelSizing(previous);
    if (previous && !next && bounds) previous.style.height = bounds.height + 'px';
    complete();
    active = next;
    if (next) {
      host.classList.toggle('rtc-sheet-phone', phone);
      placeWaitingFace();
      shade.hidden = false;
      const offset = returning ? start : next.offsetHeight + 6;
      if (returning && Math.abs(next.offsetHeight - bounds.height) >= 1 && moving()) {
        next.style.height = bounds.height + 'px';
        beginChange(next);
      }
      const duration = phone ? transition : response;
      const frames = phone
        ? [{ transform: 'translateY(' + offset + 'px)' }, { transform: 'translateY(0)' }]
        : [
            current || { transform: 'translateY(-8px)', opacity: 0.4 },
            { transform: 'translateY(0)', opacity: 1 },
          ];
      play(shade, [{ opacity }, { opacity: 1 }], duration);
      play(next, frames, duration);
    } else if (previous) {
      placeWaitingFace();
      previous.inert = true;
      leaving = previous;
      reopen = restore;
      // The exposed call is interactive as soon as the sheet closes. Keep
      // its former footprint shielded against taps through to hangup.
      shade.dataset.closing = '';
      shade.style.setProperty(
        '--sheet-bounds',
        [
          bounds.top - area.top,
          area.right - bounds.right,
          Math.max(0, area.bottom - bounds.bottom),
          bounds.left - area.left,
        ]
          .map((n) => n + 'px')
          .join(' ')
      );
      const height = previous.offsetHeight + inset;
      const duration = phone ? Math.max(82, 196 * (1 - start / Math.max(1, height))) : 150;
      // Match the first slope of the exit to the finger's release speed.
      const slope = ((velocity || 0) * duration) / Math.max(1, height + 6 - start);
      const launch = Math.min(0.9, Math.max(0, 0.34 * slope));
      const exit = 'cubic-bezier(.34,' + launch + ',.51,.96)';
      const frames = phone
        ? [{ transform: 'translateY(' + start + 'px)' }, { transform: 'translateY(' + (height + 6) + 'px)' }]
        : [current || { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-9px)' }];
      const easing = velocity == null ? glide : exit;
      play(shade, [{ opacity }, { opacity: 0 }], duration, easing);
      play(previous, frames, duration, easing, complete);
    }
  }
  function cancelSizing(panel) {
    cancelAnimationFrame(finalize);
    pending = null;
    heightAnimation?.cancel();
    heightAnimation = null;
    panel?.style.removeProperty('height');
  }
  // Pin the currently painted height *before* replacing the rows. A second
  // navigation in the same frame takes over this exact height. The next
  // frame measures the destination once, without reflowing the call stage.
  function beginChange(panel) {
    if (panel !== active || panel.hidden || !panel.animate) return;
    if (!moving()) return cancelSizing(panel);
    if (pending?.panel === panel) return;
    const height = panel.getBoundingClientRect().height;
    const source = page(panel)?.firstElementChild;
    cancelSizing(panel);
    panel.style.height = height + 'px';
    pending = { panel, height, source };
    finalize = requestAnimationFrame(resize);
  }
  const page = (panel) => panel.querySelector('[data-section]:not([hidden]),.ballot-body');
  function resize() {
    if (!pending || gesture) return;
    const { panel, height, source } = pending;
    pending = null;
    panel.style.removeProperty('height');
    if (!moving() || panel.hidden || panel !== active) return;
    const target = panel.getBoundingClientRect().height;
    placeWaitingFace(target);
    const content = page(panel);
    if (content && source !== content.firstElementChild) {
      const title = panel.querySelector('header b');
      const opacity = slides.has(title) ? getComputedStyle(title).opacity : 0.72;
      for (const element of [title, content]) play(element, [{ opacity }, { opacity: 1 }], response);
    }
    if (Math.abs(height - target) < 1) return;
    heightAnimation = panel.animate([{ height: height + 'px' }, { height: target + 'px' }], {
      duration: transition,
      easing: glide,
    });
  }
  // During exit the covered controls are inert. Catch the moving grip in
  // its shield, then transfer this pointer to the same restored header.
  shade.addEventListener(
    'pointerdown',
    (event) => {
      if (
        !leaving ||
        !reopen ||
        !event.isPrimary ||
        event.pointerType !== 'touch' ||
        !host.classList.contains('rtc-sheet-phone')
      )
        return;
      const header = leaving.querySelector('header');
      const rect = header.getBoundingClientRect();
      if (event.clientY < rect.top || event.clientY > rect.bottom) return;
      event.preventDefault();
      reopen();
      press(event, header);
    },
    events
  );
  function press(event, header = event.currentTarget) {
    if (
      !active ||
      gesture ||
      !event.isPrimary ||
      event.pointerType !== 'touch' ||
      event.target.closest('button,input') ||
      !host.classList.contains('rtc-sheet-phone')
    )
      return;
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
    const inset = parseFloat(sheet.style.getPropertyValue('--rtc-above-keyboard')) || 0;
    const offset = rect.bottom + inset - host.getBoundingClientRect().bottom;
    gesture = {
      id: event.pointerId,
      sheet,
      start: event.clientY,
      x: event.clientX,
      height: rect.height,
      origin: offset,
      opacity: Number(getComputedStyle(shade).opacity),
      offset,
      lastTime: event.timeStamp,
      speed: 0,
    };
    try {
      header.setPointerCapture(event.pointerId);
    } catch {
      release(event);
    }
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
    const y = (g.origin < 0 ? g.origin / 0.15 : g.origin) + dy;
    const offset = y < 0 ? Math.max(-12, y * 0.15) : Math.min(g.height, y);
    if (offset !== g.offset) {
      g.speed = (offset - g.offset) / Math.max(8, event.timeStamp - g.lastTime);
      g.lastTime = event.timeStamp;
    }
    g.offset = offset;
    g.sheet.style.transform = 'translateY(' + offset + 'px)';
    // Interpolate from the captured shade in both directions so the
    // first move cannot flash, even after regrabbing a moving sheet.
    const origin = Math.max(0, g.origin);
    const opacity =
      offset <= 0
        ? 1
        : offset < origin
          ? 1 - ((1 - g.opacity) * offset) / origin
          : (g.opacity * (g.height - offset)) / Math.max(1, g.height - origin);
    shade.style.opacity = String(opacity);
  }
  function release(event) {
    if (event.type === 'lostpointercapture' && event.target !== event.currentTarget) return;
    const g = gesture;
    if (g?.id !== event.pointerId) return;
    const up = event.type === 'pointerup';
    if (up) move(event);
    const speed = up && event.timeStamp - g.lastTime <= 50 ? g.speed : 0;
    const travel = g.offset - g.origin;
    if (up && travel > 18 && speed > -0.2 && (travel > (g.height - g.origin) * 0.4 || speed > 0.5)) {
      g.velocity = speed;
      shade.click();
      return;
    }
    const opacity = Number(shade.style.opacity);
    clearGesture();
    for (const animation of [slides.get(g.sheet), slides.get(shade), heightAnimation]) {
      if (animation?.playState === 'paused') animation.play();
    }
    if (pending) {
      cancelAnimationFrame(finalize);
      finalize = requestAnimationFrame(resize);
    }
    if (!g.moved || Math.abs(g.offset) < 1) return;
    const fade = sheetSpring(g.offset, speed, (y) => ({
      opacity: Math.max(0, 1 - (1 - opacity) * (y / g.offset)),
    }));
    play(g.sheet, sheetSpring(g.offset, speed), 256, 'linear');
    play(shade, fade, 256, 'linear');
  }
  for (const button of host.querySelectorAll('.rtc-dialog header button'))
    bindCallNavigationTap(button, events);
  for (const header of host.querySelectorAll('.rtc-dialog header')) {
    header.addEventListener('pointerdown', press, events);
    header.addEventListener('pointermove', move, events);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      header.addEventListener(name, release, events);
  }
  function settle() {
    cancelSizing(active);
    clearGesture();
    for (const el of slides.keys()) cancel(el);
    complete();
  }
  reduced.addEventListener('change', settle, events);
  window.addEventListener(
    'resize',
    () => {
      if (!active && !leaving) return;
      settle();
      host.classList.toggle('rtc-sheet-phone', host.clientWidth <= 620 && host.clientHeight > 485);
      fitKeyboard();
      placeWaitingFace();
    },
    events
  );
  document.addEventListener('visibilitychange', settle, events);
  events.signal.addEventListener('abort', settle, { once: true });
  return { enter, beginChange };
}

// Keep the room under the finger until the user lets go. All motion
// stays on the existing surface so video and audio stay attached.
function callMinimizeGesture(host, shrink, allowed, events, native = false) {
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
    // Let the container measure the release position before clearing it.
    if (complete) shrink.click();
    reset();
    // The browser's return strip takes over the release geometry synchronously.
    // Native shells transform the WebView on the next frame, so unwind the
    // inner offset along with that fold instead of snapping back first.
    if ((!complete || native) && offset > 0 && !reduced.matches && !document.hidden && host.animate) {
      released = offset;
      settling = host.animate([pose(offset), pose(0)], {
        duration: complete ? 225 : 212,
        easing: complete ? 'cubic-bezier(.36,.06,.24,1)' : 'cubic-bezier(.16,.76,.26,1)',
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
      if (touch) return;
      if (
        !e.isPrimary ||
        e.pointerType !== 'touch' ||
        !allowed() ||
        !e.target.closest('.rtc-stage,.rtc-top') ||
        e.target.closest('input,select,.rtc-dialog,.rtc-shade,.rtc-casting,.rtc-screens') ||
        (e.target.closest('button') &&
          !e.target.closest('.rtc-tap-grid .rtc-faces .rtc-tile:not(.rtc-featured) .rtc-focus'))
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
  return () => {
    if (!native || !settling) reset();
  };
}
