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

// Follow the row order even when the number of columns changes. Divide
// rows that need to split first, slide into the free space, and only then
// merge rows. Never snapshot or keep a departing participant on screen.
function coronaGridPath(items) {
  function band(item, key, other) {
    const row = item[key];
    const across = items.filter((cell) => Math.abs(cell[key].y - row.y) < 1);
    const groups = [...new Set(across.map((cell) => cell[other].y))].sort((a, b) => a - b);
    if (groups.length < 2) return row;
    const h = row.h / groups.length;
    return {
      ...row,
      y: row.y - row.h / 2 + h * (groups.indexOf(item[other].y) + 0.5),
      h: Math.max(1, h - 4),
    };
  }
  const lines = items.map((item) => ({
    from: band(item, 'from', 'to'),
    to: band(item, 'to', 'from'),
  }));
  const split = lines.some((line, i) => line.from !== items[i].from);
  const merge = lines.some((line, i) => line.to !== items[i].to);
  // Keep both seams on the keyframe grid, so interpolation between
  // adjacent browser frames cannot cut across the new row boundary.
  const begin = split ? 0.2 : 0,
    finish = merge ? 0.8 : 1;
  function mix(a, b, t) {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      w: a.w + (b.w - a.w) * t,
      h: a.h + (b.h - a.h) * t,
    };
  }
  return (i, t) => {
    if (t < begin) return mix(items[i].from, lines[i].from, t / begin);
    if (t > finish) return mix(lines[i].to, items[i].to, (t - finish) / (1 - finish));
    return mix(lines[i].from, lines[i].to, (t - begin) / (finish - begin));
  };
}

// Preserve media nodes and their decoders on each layout change. Measure the
// existing tiles once, then animate only transforms from the old visual boxes.
function callLayoutMotion(stage) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const animations = new Map();
  let destroyed = false,
    collapsed = false;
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
      const media = view.querySelector('video');
      const screen = view.classList.contains('rtc-casting');
      const image = screen ? media.getBoundingClientRect() : rect;
      const reading = screen && view.classList.contains('rtc-reading-screen');
      const pose =
        reading && media.style.transform && window.DOMMatrix ? new DOMMatrix(media.style.transform) : null;
      const scale = pose ? Math.hypot(pose.a, pose.b) : 1;
      const width = reading ? media.clientWidth * scale : image.width;
      const height = reading
        ? (media.clientHeight - 2 * (view.querySelector('.rtc-zoom')?.offsetHeight || 0)) * scale
        : image.height;
      result.set(view, {
        x: image.left + image.width / 2,
        y: image.top + image.height / 2,
        w:
          screen && media.videoHeight
            ? Math.min(width, (Math.max(1, height) * media.videoWidth) / media.videoHeight)
            : width,
        h: Math.max(1, height),
        angle: pose ? (Math.atan2(pose.b, pose.a) * 180) / Math.PI : 0,
        seat: {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          w: rect.width,
          h: rect.height,
          avatar: screen
            ? 1
            : view.querySelector('.rtc-portrait span')?.getBoundingClientRect().width ||
              Math.min(rect.width, rect.height) * 0.34,
        },
      });
    }
    return result;
  }
  function move(el, frames, duration) {
    if (!el?.animate) return;
    const animation = el.animate(frames, {
      duration,
      easing: duration >= 250 ? 'cubic-bezier(.24,.57,.27,1)' : 'cubic-bezier(.17,.79,.24,1)',
    });
    animations.set(el, animation);
    animation.onfinish = () => {
      if (animations.get(el) === animation) animations.delete(el);
    };
  }
  function grid(previous, next) {
    const retained = [];
    const arriving = [];
    for (const [view, item] of next) {
      const to = item.seat,
        from = previous.get(view)?.seat;
      if (from) retained.push({ view, from, to });
      else arriving.push({ view, to });
    }
    // When the group returns to a duet, the stage is already full size.
    // Let the remaining person settle in place instead of growing a tiny
    // thumbnail over a blank call.
    if (next.size === 1) {
      const tile = next.keys().next().value;
      const layer = tile.querySelector(tile.classList.contains('rtc-visible') ? 'video' : '.rtc-portrait');
      move(
        layer,
        [
          { opacity: 0.76, scale: 0.94 },
          { opacity: 1, scale: 1 },
        ],
        196
      );
      return;
    }
    // Start new seats in a free seam of the previous layout. A participant
    // entering the last row opens it from below, while one joining an
    // existing row makes space horizontally next to the retained tiles.
    for (const { view, to } of arriving) {
      const row = retained.filter((r) => !r.entering && Math.abs(r.to.y - to.y) < 1);
      const above = retained
        .filter((r) => !r.entering && r.to.y < to.y)
        .sort((a, b) => b.from.y + b.from.h / 2 - (a.from.y + a.from.h / 2))[0];
      let from;
      if (row.length) {
        const neighbour = row.reduce((best, n) =>
          n.from.y > best.from.y || (n.from.y === best.from.y && n.from.x > best.from.x) ? n : best
        );
        // Keep a newly arrived preview on the same side as its final slot.
        const side = to.x < neighbour.to.x ? -1 : 1;
        const old = neighbour.from;
        from = { ...to, x: old.x + side * (old.w / 2 + 1), y: old.y, h: old.h, w: 1 };
      } else if (previous.size) {
        const edge = above
          ? above.from.y + above.from.h / 2 + 1
          : Math.min(...[...previous.values()].map((s) => s.seat.y - s.seat.h / 2)) - 1;
        from = { ...to, h: 1, y: edge };
      }
      if (from) retained.push({ view, to, from, entering: true });
    }
    const path = coronaGridPath(retained);
    retained.forEach((item, i) => seat(item, (t) => path(i, t)));
  }
  function seat({ view, from, to, entering }, path) {
    const frames = [],
      portrait = [],
      video = [],
      caption = [];
    const screen = view.classList.contains('rtc-casting');
    const camera = screen || view.classList.contains('rtc-visible');
    const count = 20;
    let moving = false;
    for (let i = 0; i <= count; i++) {
      const progress = i / count,
        box = path(progress);
      const dx = box.x - to.x,
        dy = box.y - to.y;
      const x = box.w / to.w,
        y = box.h / to.h;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(box.w - to.w) + Math.abs(box.h - to.h) > 0.5) moving = true;
      const size =
        Math.min(from.avatar + (to.avatar - from.avatar) * progress, box.w * 0.55, box.h * 0.55) / to.avatar;
      const fit = screen ? Math.min(x, y) : Math.max(x, y);
      const opacity = entering
        ? Math.max(0, Math.min(1, (box.h - 18) / 42, (box.w - 16) / 42, screen ? (y - 0.29) / 0.37 : 1))
        : 1;
      frames.push({ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + x + ',' + y + ')', opacity });
      if (!camera) portrait.push({ scale: size / x + ' ' + size / y });
      else video.push({ scale: Math.min(5, fit / x) + ' ' + Math.min(5, fit / y) });
      caption.push({
        scale: Math.min(4, 1 / x) + ' ' + Math.min(4, 1 / y),
        transformOrigin: 'left bottom',
        opacity: Math.max(
          0,
          Math.min(1, (box.h - 24) / 16, (box.w - 40) / 22, screen ? (y - 0.64) / 0.22 : 1)
        ),
      });
    }
    if (!moving) return;
    const duration = 256;
    move(view, frames, duration);
    if (camera) move(view.querySelector('video'), video, duration);
    else for (const child of view.querySelectorAll('.rtc-portrait > *')) move(child, portrait, duration);
    move(view.querySelector('.rtc-label'), caption, duration);
    if (camera) {
      const glyphs = caption.map((step) => ({ ...step, transformOrigin: 'center' }));
      for (const icon of view.querySelectorAll('.rtc-focus svg, .rtc-pip svg, [data-rtc="flip"] svg'))
        move(icon, glyphs, duration);
    }
  }
  // Setting the selected item to absolute makes the grid redistribute
  // its other children. Keep those live tiles in their old bounds until
  // the expanding view covers them. Removed streams never leave a copy.
  function backdrop(old, selected) {
    const bounds = stage.getBoundingClientRect();
    for (const [tile, { seat }] of old) {
      if (tile === selected || !tile.isConnected || !tile.inert) continue;
      const frame = {
        position: 'absolute',
        inset: 'auto',
        left: seat.x - seat.w / 2 - bounds.left + 'px',
        top: seat.y - seat.h / 2 - bounds.top + 'px',
        width: seat.w + 'px',
        height: seat.h + 'px',
        maxWidth: 'none',
        maxHeight: 'none',
        zIndex: 0,
      };
      move(
        tile,
        [
          { ...frame, opacity: 1 },
          { ...frame, opacity: 0.55, offset: 0.46 },
          { ...frame, opacity: 0 },
        ],
        223
      );
    }
  }
  // Scale the tile and its video separately. The shared document keeps
  // its proportions, with the caption and toolbar outside its aperture.
  function focusScreen(view, video, from, to) {
    const a = from.seat,
      b = to.seat,
      outer = [],
      image = [];
    const duration = 256;
    for (let i = 0; i <= 16; i++) {
      const t = i / 16,
        left = 1 - t;
      const sx = (a.w * left + b.w * t) / b.w,
        sy = (a.h * left + b.h * t) / b.h;
      const dx = (a.x - b.x) * left,
        dy = (a.y - b.y) * left;
      const width = (from.w * left + to.w * t) / to.w;
      const shift = ((from.y - a.y) * left + (to.y - b.y) * t) / sy - (to.y - b.y);
      const pan = ((from.x - a.x) * left + (to.x - b.x) * t) / sx - (to.x - b.x);
      outer.push({
        zIndex: 4,
        transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')',
      });
      const pose = { translate: pan + 'px ' + shift + 'px', scale: width / sx + ' ' + width / sy };
      if (from.angle) pose.transform = 'rotate(' + from.angle * left + 'deg)';
      image.push(pose);
    }
    move(view, outer, duration);
    move(video, image, duration);
    for (const control of view.querySelectorAll(
      '.rtc-label, .rtc-pip, .rtc-focus, .rtc-presenters, .rtc-zoom'
    )) {
      move(control, [{ opacity: 0 }, { opacity: 0, offset: 0.64 }, { opacity: 1 }], duration);
    }
  }
  function finish() {
    pending = 0;
    const from = first,
      kind = mode,
      selected = target;
    first = null;
    mode = 'grid';
    target = null;
    if (destroyed || collapsed || !from?.size || !stage.isConnected || document.hidden || reduced.matches)
      return;
    const last = boxes();
    if (kind === 'grid') return grid(from, last);
    if (kind === 'enter') backdrop(from, selected);
    const ended = kind === 'exit' && !selected?.isConnected;
    for (const [view, to] of last) {
      const start = from.get(view);
      const layer = view.querySelector(view.classList.contains('rtc-visible') ? 'video' : '.rtc-portrait');
      if (!layer) continue;
      if (!start) {
        // Once a broadcast stops its last frame must disappear immediately.
        // Settle the remaining surface without retaining any pixels from it.
        if (ended)
          move(
            view,
            [
              { opacity: 0.55, scale: 0.935 },
              { opacity: 1, scale: 1 },
            ],
            196
          );
        else if (kind === 'switch') move(layer, [{ opacity: 0.58 }, { opacity: 1 }], 155);
        else move(view, [{ opacity: 0.22 }, { opacity: 1 }], 211);
        continue;
      }
      if (view !== selected) continue;
      const dx = start.x - to.x,
        dy = start.y - to.y;
      const width = start.w / to.w,
        height = start.h / to.h;
      if (!Number.isFinite(width) || !Number.isFinite(height)) continue;
      if (Math.abs(dx) + Math.abs(dy) < 1 && Math.abs(width - 1) + Math.abs(height - 1) < 0.01) continue;
      if (view.classList.contains('rtc-casting') && view.classList.contains('rtc-visible')) {
        focusScreen(view, layer, start, to);
        continue;
      }
      const offset = (delta) => Math.max(-18, Math.min(18, delta * 0.2));
      const scale = Math.max(0.94, Math.min(1.09, Math.min(width, height)));
      const translate = offset(dx) + 'px ' + offset(dy) + 'px';
      move(
        layer,
        [
          { translate, scale },
          { translate: '0px 0px', scale: 1 },
        ],
        202
      );
    }
  }
  function before(kind = 'grid', view = null) {
    if (destroyed || collapsed || document.hidden || reduced.matches || !stage.isConnected) return;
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
  document.addEventListener('visibilitychange', stop);
  window.addEventListener('resize', stop);
  return {
    before,
    stop,
    collapse(value) {
      collapsed = value;
      if (value) stop();
    },
    destroy() {
      destroyed = true;
      stop();
      document.removeEventListener('visibilitychange', stop);
      window.removeEventListener('resize', stop);
      reduced.removeEventListener('change', stop);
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
    animation.onfinish = () => {
      if (slides.get(el) !== animation) return;
      slides.delete(el);
      end?.();
    };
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
    delete leaving.dataset.dismissing;
    leaving = null;
    if (!active) shade.hidden = true;
  }
  function enter(next) {
    const previous = active;
    if (next === previous) return;
    const start = gesture?.offset || 0;
    clearGesture();
    heightAnimation?.cancel();
    heightAnimation = null;
    complete();
    active = next;
    if (next) {
      const phone = host.clientWidth <= 620 && host.clientHeight > 485;
      host.classList.toggle('rtc-sheet-phone', phone);
      shade.hidden = false;
      play(shade, [{ opacity: 0 }, { opacity: 1 }], 145);
      play(next, [{ transform: 'translateY(' + (phone ? 22 : -9) + 'px)' }, { transform: 'none' }], 210);
    } else if (previous) {
      previous.dataset.dismissing = '';
      previous.inert = true;
      leaving = previous;
      const phone = host.classList.contains('rtc-sheet-phone');
      const height = previous.offsetHeight;
      const end = phone ? height + 6 : -12;
      const duration = phone && start ? Math.max(70, 170 * (1 - start / Math.max(1, height))) : 145;
      const frames = phone
        ? [{ transform: 'translateY(' + start + 'px)' }, { transform: 'translateY(' + end + 'px)' }]
        : [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-9px)' }];
      play(
        shade,
        [{ opacity: Math.max(0, 1 - start / Math.max(1, height)) }, { opacity: 0 }],
        duration,
        'ease-in'
      );
      play(previous, frames, duration, 'cubic-bezier(.32,.02,.4,1)', complete);
    }
  }
  // One measured change per page switch, never a layout read per frame.
  // Limit interpolation to the isolated panel so remote video stays put.
  function beginChange(panel) {
    if (reduced.matches || panel !== active || panel.hidden || gesture || slides.has(panel)) return;
    const oldHeight = panel.getBoundingClientRect().height;
    heightAnimation?.cancel();
    heightAnimation = null;
    cancelAnimationFrame(finalize);
    finalize = requestAnimationFrame(() => {
      if (panel.hidden || panel !== active || !panel.animate || reduced.matches || gesture) return;
      const nextHeight = panel.getBoundingClientRect().height;
      if (Math.abs(oldHeight - nextHeight) < 1) return;
      const a = panel.animate([{ height: oldHeight + 'px' }, { height: nextHeight + 'px' }], {
        duration: 186,
        easing: glide,
      });
      heightAnimation = a;
      a.onfinish = () => {
        if (heightAnimation === a) heightAnimation = null;
      };
    });
  }
  function press(event) {
    if (
      !active ||
      !event.isPrimary ||
      event.pointerType !== 'touch' ||
      event.target.closest('button,input') ||
      !host.classList.contains('rtc-sheet-phone')
    )
      return;
    const header = event.currentTarget;
    if (!active.contains(header)) return;
    const sheet = active;
    const rect = sheet.getBoundingClientRect();
    const dy = rect.bottom - host.getBoundingClientRect().bottom;
    cancel(sheet);
    cancel(shade);
    heightAnimation?.cancel();
    gesture = {
      id: event.pointerId,
      sheet,
      start: event.clientY - Math.max(0, dy),
      x: event.clientX,
      height: rect.height,
      offset: Math.max(0, dy),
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
    }
    const offset = Math.min(g.height, Math.max(0, dy));
    g.samples.push([event.timeStamp, event.clientY]);
    while (g.samples.length > 2 && event.timeStamp - g.samples[0][0] > 80) g.samples.shift();
    g.offset = offset;
    g.sheet.style.transform = 'translateY(' + offset + 'px)';
    shade.style.opacity = String(Math.max(0, 1 - offset / g.height));
  }
  function release(event) {
    const g = gesture;
    if (g?.id !== event.pointerId) return;
    if (event.type === 'pointerup') move(event);
    const [when, y] = g.samples[0];
    const elapsed = event.timeStamp - when;
    const speed = elapsed >= 10 && elapsed <= 130 ? (event.clientY - y) / elapsed : 0;
    if (
      event.type === 'pointerup' &&
      g.moved &&
      (g.offset > g.height * 0.3 || (g.offset > 18 && speed > 0.8))
    ) {
      shade.click();
      return;
    }
    clearGesture();
    if (g.offset < 1) return;
    play(g.sheet, sheetSpring(g.offset, speed), 256, 'linear');
    play(shade, [{ opacity: Math.max(0, 1 - g.offset / g.height) }, { opacity: 1 }], 185);
  }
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
