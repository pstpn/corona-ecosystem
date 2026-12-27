'use strict';

// In portrait, six seats form three rows until the first screen opens.
// The two middle seats change sides. Fold them into the centre seam
// before opening the outer columns, keeping the other four as anchors.
function coronaSixSeats(items, mix) {
  const faces = items.filter((cell) => !cell.to.screen);
  if (faces.length !== 6 || faces.some((c) => c.entering)) return null;
  function regular(key, columns) {
    return faces.every((cell, i) => {
      const row = faces[i - (i % columns)][key];
      const col = faces[i % columns][key];
      return (
        Math.abs(cell[key].x - col.x) < 0.5 &&
        Math.abs(cell[key].y - row.y) < 0.5 &&
        (!i || (i % columns === 0 ? cell[key].y > faces[i - 1][key].y : cell[key].x > faces[i - 1][key].x))
      );
    });
  }
  const reverse = regular('from', 3) && regular('to', 2);
  if (!reverse && !(regular('from', 2) && regular('to', 3))) return null;
  const before = reverse ? 'to' : 'from',
    after = reverse ? 'from' : 'to';
  const position = (key, i) => faces[i][key];
  const middle = (i, t, vertical) => {
    const a = position(before, 0),
      b = position(before, 5);
    const gap = Math.max(2, position(before, 1).x - a.x - a.w);
    const first = mix(a, position(after, 0), t);
    const end = mix(b, position(after, 5), t);
    const left = first.x - first.w / 2,
      right = end.x + end.w / 2;
    const top = first.y - first.h / 2,
      bottom = end.y + end.h / 2;
    const w = (right - left - gap) / 2,
      h = (bottom - top - gap) / 2;
    const x = i % 2 ? right - w / 2 : left + w / 2;
    const y = i < 3 ? top + h / 2 : bottom - h / 2;
    if (i === 2 || i === 3)
      return vertical
        ? { x, y: (top + bottom) / 2, w, h: 1 }
        : { x: i === 2 ? right + 0.5 : left - 0.5, y, w: 1, h };
    return { x, y, w, h };
  };
  return (index, phase) => {
    const cell = items[index];
    const i = faces.indexOf(cell);
    if (i < 0) return mix(cell.from, cell.to, phase);
    const t = reverse ? 1 - phase : phase;
    const p0 = 0.55,
      p1 = 0.6;
    const fold = middle(i, p0, true),
      open = middle(i, p1, false);
    const box =
      t < p0
        ? mix(cell[before], fold, t / p0)
        : t > p1
          ? mix(open, cell[after], (t - p1) / (1 - p1))
          : mix(fold, open, (t - p0) / (p1 - p0));
    if (i === 2 || i === 3)
      box.opacity = Math.max(
        0,
        Math.min(1, (box.w - 8) / 42, (box.h - 8) / 40, t <= p0 ? (p0 - t) / 0.17 : (t - p1) / 0.17)
      );
    return box;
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
  const six = coronaSixSeats(items, mix);
  if (six) return six;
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
  let overview;
  let destroyed = false,
    collapsed = false;
  let first,
    pending = 0,
    mode = 'grid',
    target = null;
  // Inside an ongoing call, fade only the picture the remote player
  // already displays. Pause it before making any layout change. Never copy
  // a frame, keep a local capture alive, or wait for motion to hang up.
  const surfaces = new Set();
  function removeSurfaces() {
    for (const release of surfaces) release();
  }
  function dismissScreen(tile, video) {
    if (
      destroyed ||
      collapsed ||
      document.hidden ||
      reduced.matches ||
      !video?.animate ||
      tile.inert ||
      !tile.isConnected ||
      tile.dataset.local !== 'false' ||
      !tile.matches('.rtc-screens .rtc-visible') ||
      tile.classList.contains('rtc-magnified') ||
      tile.hasAttribute('data-zooming') ||
      video.readyState < 2 ||
      video.paused ||
      !video.muted ||
      video.srcObject?.getAudioTracks?.().length ||
      document.pictureInPictureElement === video ||
      video.webkitPresentationMode === 'picture-in-picture'
    )
      return false;
    const track = video.srcObject?.getVideoTracks?.()[0];
    if (!track || track.readyState !== 'live' || track.muted) return false;
    // Another share may have disappeared earlier in this same update.
    // Use the pre-change picture bounds, not an already reflowed grid.
    const picture = first?.get(tile);
    if (!picture || picture.angle || picture.w < 1 || !video.videoWidth || !video.videoHeight) return false;
    const bounds = stage.getBoundingClientRect();
    const h = (picture.w * video.videoHeight) / video.videoWidth;
    const selected = tile.classList.contains('rtc-featured');
    let effect, limit;
    const release = () => {
      if (!surfaces.delete(release)) return;
      clearTimeout(limit);
      video.removeEventListener('play', release);
      track.removeEventListener('ended', release);
      track.removeEventListener('mute', release);
      video.srcObject = null;
      effect?.cancel();
      video.remove();
    };
    video.autoplay = false;
    video.pause();
    surfaces.add(release);
    video.addEventListener('play', release);
    track.addEventListener('ended', release);
    track.addEventListener('mute', release);
    limit = setTimeout(release, 180);
    try {
      video.className = 'rtc-fading-seat';
      video.setAttribute('aria-hidden', 'true');
      Object.assign(video.style, {
        left: picture.x - picture.w / 2 - bounds.left + 'px',
        top: picture.y - h / 2 - bounds.top + 'px',
        width: picture.w + 'px',
        height: h + 'px',
        zIndex: selected ? '3' : '1',
      });
      stage.append(video);
      const frames = selected
        ? [
            { opacity: 1, clipPath: 'inset(0% 0 0 round 5px)' },
            { opacity: 0.88, offset: 0.55 },
            { opacity: 0, clipPath: 'inset(100% 0 0 round 5px)' },
          ]
        : [
            { opacity: 1, scale: 1 },
            { opacity: 0, scale: 0.97 },
          ];
      effect = video.animate(frames, { duration: 148, easing: 'ease-in-out' });
      effect.oncancel = effect.onfinish = release;
    } catch {
      release();
    }
    return true;
  }
  function stop() {
    removeSurfaces();
    overview = null;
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
          screen,
          letterbox:
            screen && media.videoWidth
              ? Math.max(1, (image.height * media.videoWidth) / (image.width * media.videoHeight))
              : screen
                ? Math.max(1, (image.height * 16) / (image.width * 9))
                : 1,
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
  function move(el, frames, duration, easing) {
    if (!el?.animate) return;
    const animation = el.animate(frames, {
      duration,
      easing: easing ?? (duration >= 250 ? 'cubic-bezier(.24,.57,.27,1)' : 'cubic-bezier(.17,.79,.24,1)'),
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
    // The full-size background appears immediately. Its live portrait
    // starts near the old seat, linking the two layouts without keeping
    // either a stopped broadcast or a departed person's avatar visible.
    if (next.size === 1) {
      const tile = next.keys().next().value;
      const before = previous.get(tile)?.seat;
      const after = next.get(tile).seat;
      const visible = tile.classList.contains('rtc-visible');
      const scale = visible ? 0.98 : Math.max(0.7, Math.min(0.94, (before?.avatar || 70) / after.avatar));
      if (before && previous.size > 1) {
        const top = before.y - after.y + (after.h - before.h) / 2;
        const left = before.x - after.x + (after.w - before.w) / 2;
        const crop = [top, after.w - left - before.w, after.h - top - before.h, left]
          .map((n) => Math.max(0, n) + 'px')
          .join(' ');
        move(
          tile,
          [
            { clipPath: 'inset(' + crop + ' round 16px)', zIndex: 2 },
            { clipPath: 'inset(0px 0px 0px 0px round 16px)', zIndex: 2 },
          ],
          251,
          'cubic-bezier(.16,.76,.29,1)'
        );
      }
      const dx = before ? Math.max(-after.w * 0.35, Math.min(after.w * 0.35, before.x - after.x)) : 0;
      const dy = before ? Math.max(-after.h * 0.35, Math.min(after.h * 0.35, before.y - after.y)) : 0;
      const shift = visible ? 0.06 : 1;
      const start = { translate: dx * shift + 'px ' + dy * shift + 'px', opacity: 0.8, scale };
      for (const node of tile.querySelectorAll(visible ? 'video' : '.rtc-portrait > *')) {
        move(
          node,
          [start, { translate: '0px 0px', opacity: 1, scale: 1 }],
          284,
          'cubic-bezier(.27,.58,.25,1)'
        );
      }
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
      const fit = screen ? Math.min(x, y * to.letterbox) : Math.max(x, y);
      const opacity = entering
        ? Math.max(0, Math.min(1, (box.h - 18) / 42, (box.w - 16) / 42, screen ? (y - 0.04) / 0.28 : 1))
        : (box.opacity ?? 1);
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
    if (kind === 'enter') {
      overview = new WeakMap(from);
      backdrop(from, selected);
    }
    if (kind === 'exit') {
      const anchors = overview;
      overview = null;
      if (!selected?.isConnected) {
        // A stopped stream is gone. Restore the remaining surfaces from
        // their own former positions, using only geometry and live video.
        const remaining = new Map();
        for (const [tile] of last) if (anchors?.has(tile)) remaining.set(tile, anchors.get(tile));
        if (remaining.size) grid(remaining, last);
        move(stage, [{ opacity: 0.79 }, { opacity: 1 }], 175, 'ease-out');
        return;
      }
    }
    for (const [view, to] of last) {
      const start = from.get(view);
      const layer = view.querySelector(view.classList.contains('rtc-visible') ? 'video' : '.rtc-portrait');
      if (!layer) continue;
      if (!start) {
        if (kind === 'switch') move(layer, [{ opacity: 0.58 }, { opacity: 1 }], 155);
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
    removeSurfaces();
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
    dismissScreen,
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
