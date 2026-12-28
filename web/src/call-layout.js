'use strict';

// In portrait, six seats form three rows until the first screen opens.
// The two middle seats usually keep their side. A reflow interrupted by
// another change may still need room for them to pass each other.
function coronaSixSeats(items, mix) {
  const faces = items.filter((cell) => !cell.to.screen);
  if (faces.length !== 6 || faces.some((c) => c.entering)) return null;
  function regular(columns, side = 'to') {
    const seats = faces.map((item) => item[side]);
    if (columns === 2 && seats[2].x > seats[3].x) [seats[2], seats[3]] = [seats[3], seats[2]];
    return seats.every((seat, i) => {
      const row = seats[i - (i % columns)];
      const col = seats[i % columns];
      return (
        Math.abs(seat.x - col.x) < 0.5 &&
        Math.abs(seat.y - row.y) < 0.5 &&
        (!i || (i % columns === 0 ? seat.y > seats[i - 1].y : seat.x > seats[i - 1].x))
      );
    });
  }
  const reverse = regular(2);
  if (!reverse && !regular(3)) return null;
  // Another screen may arrive or disappear halfway through the crossing.
  // A straight segment is safe if every pair keeps a separating edge.
  function clear(goal) {
    function apart(i, j, axis, size) {
      const before = (a, b) => a[axis] + (a[size] + b[size]) / 2 <= b[axis];
      return before(faces[i].from, faces[j].from) && before(goal[i], goal[j]);
    }
    const separate = (i, j) => apart(i, j, 'x', 'w') || apart(i, j, 'y', 'h');
    for (let i = 0; i < faces.length; i++) {
      for (let j = 0; j < i; j++) {
        if (!separate(i, j) && !separate(j, i)) return false;
      }
    }
    return true;
  }
  const straight = (i, t) => mix(items[i].from, items[i].to, t);
  if (clear(faces.map((cell) => cell.to))) return straight;
  const anchored = faces[2].from.x > faces[3].from.x && faces[2].to.x > faces[3].to.x;
  // The crossing occupies two centre rows only until the two faces
  // have passed each other. Then close the gap vertically while the
  // cameras travel out to their columns. Neither face needs to disappear.
  function pivot(t, position) {
    const first = mix(faces[0].from, faces[0].to, t);
    const end = mix(faces[5].from, faces[5].to, t);
    const left = first.x - first.w / 2,
      right = end.x + end.w / 2;
    const top = first.y - first.h / 2,
      bottom = end.y + end.h / 2;
    const gap = anchored ? 4 : 2;
    const side = position === 2;
    const reference = side === reverse ? faces[0].from : faces[0].to;
    const scale = anchored ? 1 : side ? 0.75 : 0.37;
    const width = reference.w * scale,
      height = reference.h * scale;
    const w = (right - left - gap - (side ? width + gap : 0)) / 2;
    const h = (bottom - top - 2 * gap - (side ? height : 2 * height + gap)) / 2;
    const y = top + h / 2;
    const x = side ? right - width / 2 : (left + right + (position === 1 ? 1 : -1) * (gap + width)) / 2;
    const upper = [
      { x: left + w / 2, y, w, h },
      { x: left + 1.5 * w + gap, y, w, h },
      { x, y: top + h + gap + height / 2, w: width, h: height },
    ];
    const lower = upper.map((b) => ({ ...b, x: left + right - b.x, y: top + bottom - b.y })).reverse();
    return upper.concat(lower);
  }
  // Finish the column change before the screen reaches its final
  // height. Whole rows move together on both sides of the crossing.
  if (anchored && regular(reverse ? 3 : 2, 'from')) {
    const start = reverse ? 0.15 : 0.2;
    const finish = reverse ? 0.8 : 0.85;
    const hinge = reverse ? 0.6 : 0.4;
    const middle = pivot(hinge, 2);
    function aligned(side, t) {
      const first = mix(faces[0].from, faces[0].to, t);
      const last = mix(faces[5].from, faces[5].to, t);
      const top = first.y - first.h / 2,
        bottom = last.y + last.h / 2;
      const origin = faces[0][side].y - faces[0][side].h / 2;
      const span = faces[5][side].y + faces[5][side].h / 2 - origin;
      const ratio = (bottom - top) / span;
      return faces.map((pair) => {
        const cell = pair[side];
        return { ...cell, y: top + (cell.y - origin) * ratio, h: cell.h * ratio };
      });
    }
    const entering = aligned('from', start);
    const settled = aligned('to', finish);
    return (index, t) => {
      const item = items[index],
        i = faces.indexOf(item);
      if (i < 0) return straight(index, t);
      if (t < start) return mix(item.from, entering[i], t / start);
      if (t < hinge) return mix(entering[i], middle[i], (t - start) / (hinge - start));
      if (t < finish) return mix(middle[i], settled[i], (t - hinge) / (finish - hinge));
      return mix(settled[i], item.to, (t - finish) / (1 - finish));
    };
  }
  const times = anchored ? [reverse ? 0.4 : 0.6] : reverse ? [0.25, 0.45, 0.65] : [0.35, 0.55, 0.75];
  const crossing = times.map((t, i) => pivot(t, anchored ? 2 : reverse ? 2 - i : i));
  // Skip already completed parts of the turn if another event intervenes.
  const end = times.length - 1;
  let start = end;
  while (start >= 0 && !clear(crossing[start])) start--;
  if (start < 0) return null;
  return (index, t) => {
    const i = faces.indexOf(items[index]);
    if (i < 0) return straight(index, t);
    if (t <= times[start]) return mix(items[index].from, crossing[start][i], t / times[start]);
    if (t >= times[end]) return mix(crossing[end][i], items[index].to, (t - times[end]) / (1 - times[end]));
    const k = t < times[1] ? 0 : 1;
    return mix(crossing[k][i], crossing[k + 1][i], (t - times[k]) / (times[k + 1] - times[k]));
  };
}

// Follow the row order even when the number of columns changes. Divide
// rows that need to split first, slide into the free space, and only then
// merge rows. Never snapshot or keep a departing participant on screen.
function coronaGridPath(items) {
  const six = coronaSixSeats(items, mix);
  if (six) return six;
  function band(item, key, other) {
    const row = item[key];
    const across = items.filter((cell) => Math.abs(cell[key].y - row.y) < 1);
    const rows = [...new Set(across.map((cell) => cell[other].y))].sort((a, b) => a - b);
    // Two neighbours can trade sides if someone ahead of them leaves.
    // Give them separate lanes in the same order at both ends.
    const groups = rows.flatMap((y) => {
      const line = across.filter((cell) => cell[other].y === y);
      const reverse = line.some((a) => line.some((b) => (a.from.x - b.from.x) * (a.to.x - b.to.x) < 0));
      return reverse ? line.map((cell) => [cell]) : [line];
    });
    if (groups.length < 2) return row;
    const h = row.h / groups.length;
    return {
      ...row,
      y: row.y - row.h / 2 + h * (groups.findIndex((line) => line.includes(item)) + 0.5),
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

// A new page grows with its seat. Include any spare letterbox height
// without revealing an isolated fragment of a word or clipping the page.
function coronaScreenReveal(box, x, y, letterbox = 1) {
  const edge = Math.min(x, y);
  // Ease off the last third of the width even if a tall slot already
  // has room for the entire landscape page.
  const fit = Math.min(0.61 + 0.39 * edge, x, y * Math.min(6, letterbox));
  // Reveal the content once it has enough width to read. A small, bright
  // copy at the beginning distracts from the people moving into the grid.
  const ink = Math.max(0, Math.min(1, (fit - 0.29) / 0.46));
  const fade = Math.max(0, Math.min(1, (edge - 0.075) / 0.175, (box.h - 16) / 30, (box.w - 16) / 30));
  return {
    scale: fit / x + ' ' + fit / y,
    ink: ink * ink * (3 - 2 * ink),
    opacity: fade * fade * (3 - 2 * fade),
  };
}

// Fit a document into the visible window at any instant of a quarter
// turn. The same geometry is used in the reader and on return to a tile.
function coronaTurnFit(w, h, angle, width, height) {
  const radians = (angle * Math.PI) / 180;
  const sine = Math.abs(Math.sin(radians));
  const cosine = Math.abs(Math.cos(radians));
  const across = w * cosine + h * sine;
  const down = w * sine + h * cosine;
  return { across, down, scale: Math.min(width / across, height / down) };
}

// Match Android's system window to the selected media. Provide the
// visible rectangle as fractions so WebView scaling and insets stay native.
function coronaPictureGeometry(view, video) {
  const reading = view.classList.contains('rtc-reading-screen');
  const display = view.classList.contains('rtc-casting');
  const area = (display && !reading ? video : view).getBoundingClientRect();
  const matrix =
    reading && window.DOMMatrix && video.style.transform ? new DOMMatrix(video.style.transform) : null;
  const rotated = matrix && Math.abs(matrix.b) > Math.abs(matrix.a);
  const width = rotated ? video.videoHeight : video.videoWidth;
  const height = rotated ? video.videoWidth : video.videoHeight;
  if (!width || !height || !innerWidth || !innerHeight) return {};
  const rail = view.querySelector('.rtc-zoom')?.offsetHeight || 0;
  let w = area.width,
    h = area.height - 2 * rail;
  if (display || view.classList.contains('rtc-featured')) {
    const ratio = Math.min(w / width, h / height);
    w = width * ratio;
    h = height * ratio;
  }
  const x = area.left + area.width / 2,
    y = area.top + area.height / 2;
  const source = [
    (x - w / 2) / innerWidth,
    (y - h / 2) / innerHeight,
    (x + w / 2) / innerWidth,
    (y + h / 2) / innerHeight,
  ];
  return { width, height, source };
}

const cameraFrames = new WeakMap();
function releaseCameraFrame(video) {
  const pending = cameraFrames.get(video);
  if (!pending) return;
  cameraFrames.delete(video);
  if (pending.id != null) video.cancelVideoFrameCallback?.(pending.id);
}

// WebKit can paint a remote camera while both intrinsic dimensions are
// still zero. One frame submission is sufficient proof. An old callback
// must never expose a different track, even inside the same MediaStream.
function cameraReady(view, video, track) {
  const source = video.srcObject;
  let state = cameraFrames.get(video);
  if (state && (state.source !== source || state.track !== track)) {
    releaseCameraFrame(video);
    state = null;
  }
  if (state?.shown || (video.readyState >= 2 && video.videoWidth && video.videoHeight)) return true;
  if (!state && video.requestVideoFrameCallback) {
    state = { source, track, shown: false };
    cameraFrames.set(video, state);
    state.id = video.requestVideoFrameCallback(() => {
      if (cameraFrames.get(video) !== state) return;
      state.id = null;
      if (!view.isConnected || video.srcObject !== source || source.getVideoTracks()[0] !== track) {
        releaseCameraFrame(video);
        return;
      }
      state.shown = true;
      showCallVideo(view, video);
    });
  }
  return false;
}

// Keep the portrait until a live camera has a picture. The screen viewer
// manages presentation metadata independently.
function showCallVideo(view, video) {
  const track = video.srcObject?.getVideoTracks()[0];
  const live = track?.readyState === 'live' && !track.muted;
  const camera = live && !view.classList.contains('rtc-casting');
  if (!camera) releaseCameraFrame(video);
  const waiting = camera && !cameraReady(view, video, track);
  view.classList.toggle('rtc-camera-pending', !!waiting);
  view.classList.toggle('rtc-visible', !!live && !waiting);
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
  let exitingControls, slide;
  let showReading,
    readingFrame = 0;
  function clearSlide() {
    cancelAnimationFrame(readingFrame);
    readingFrame = 0;
    if (slide?.showPrior) showReading?.(null);
    slide = null;
  }
  // Follow the same eased position as the pages and tab underline.
  // Only a crossing of the middle changes the text and minimap.
  function syncReading() {
    if (!slide || !showReading) return;
    const prior = slideDistance() > 0.5;
    if (slide.showPrior !== prior) {
      slide.showPrior = prior;
      showReading(prior ? slide.from : null);
    }
    if (prior && !slide.scrub && !slide.held) readingFrame = requestAnimationFrame(syncReading);
  }
  function clearControls() {
    exitingControls?.remove();
    exitingControls = null;
  }
  function stop() {
    clearControls();
    clearSlide();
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
      const moving = screen && animations.has(media);
      // On phones the video element can be smaller than its container.
      // Use the available frame once, including empty space above a slide.
      const frame =
        screen && !reading && !moving && media.parentElement.classList.contains('rtc-display-frame')
          ? media.parentElement.getBoundingClientRect()
          : image;
      const transform = moving ? getComputedStyle(media).transform : reading && media.style.transform;
      const pose = transform && transform !== 'none' && window.DOMMatrix ? new DOMMatrix(transform) : null;
      const angle = pose ? (Math.atan2(pose.b, pose.a) * 180) / Math.PI : 0;
      const zoom = reading && view.querySelector('.rtc-zoom');
      const rail = zoom?.offsetHeight || 0;
      let width = image.width,
        height = image.height;
      if ((reading || moving) && media.clientWidth && media.clientHeight) {
        // An early return can interrupt two nested scales. Use the actual
        // on-screen size before canceling them, including partial turns.
        const fit = coronaTurnFit(media.clientWidth, media.clientHeight, angle, width, height);
        width = media.clientWidth * fit.scale;
        height = (media.clientHeight - 2 * rail) * fit.scale;
      }
      const badge = screen ? null : view.querySelector('.rtc-portrait span')?.getBoundingClientRect();
      result.set(view, {
        x: image.left + image.width / 2,
        y: image.top + image.height / 2,
        w:
          screen && media.videoHeight
            ? Math.min(width, (Math.max(1, height) * media.videoWidth) / media.videoHeight)
            : width,
        h: Math.max(1, height),
        angle,
        reading: reading ? media.style.transform : null,
        controls: rail ? { rail, zoom, tabs: view.querySelector('.rtc-presenters') } : null,
        magnified: reading && view.classList.contains('rtc-magnified'),
        seat: {
          screen,
          showingVideo: view.classList.contains('rtc-visible'),
          letterbox:
            screen && frame.width > 0
              ? Math.max(
                  1,
                  (frame.height / frame.width) *
                    (media.videoHeight ? media.videoWidth / media.videoHeight : 16 / 9)
                )
              : 1,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          w: rect.width,
          h: rect.height,
          avatar: screen ? 1 : badge?.width || Math.min(rect.width, rect.height) * 0.34,
          // A narrow grid reserves space below each portrait for the name.
          avatarOffset: badge?.height ? badge.top + badge.height / 2 - rect.top - rect.height / 2 : 0,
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
      if (el === exitingControls?.firstElementChild) clearControls();
      if (slide?.animation === animation) clearSlide();
    };
  }
  // Only for a manual return to the grid. The viewer has released its
  // controls. Move each rail behind its edge, keeping an opaque backing
  // between the fading text and the returning grid. Never hold a video.
  function dismissControls(controls) {
    if (!controls?.tabs || controls.tabs.isConnected || controls.zoom.isConnected || !stage.animate) return;
    const bars = document.createElement('div');
    bars.className = 'rtc-exiting-controls';
    bars.inert = true;
    bars.setAttribute('aria-hidden', 'true');
    bars.style.setProperty('--rail', controls.rail + 'px');
    stage.append(bars);
    exitingControls = bars;
    for (const control of [controls.tabs, controls.zoom]) {
      const strip = document.createElement('div');
      strip.append(control);
      bars.append(strip);
      const end = control === controls.tabs ? '0 -100%' : '0 100%';
      move(
        strip,
        [{ translate: '0 0' }, { translate: '0 0', offset: 0.42 }, { translate: end }],
        116,
        'linear'
      );
      // Keep the content transparent until the backing is off screen.
      // A shorter animation would briefly restore its normal opacity.
      move(control, [{ opacity: 1 }, { opacity: 0, offset: 0.38 }, { opacity: 0 }], 116, 'linear');
    }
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
    // Start the portrait at its seat. The full backdrop is already there
    // when the other seats vanish, even if both presenters leave together.
    if (next.size === 1) {
      const tile = next.keys().next().value;
      const before = previous.get(tile)?.seat;
      if (before && previous.size === 1) return;
      const after = next.get(tile).seat;
      if (tile.classList.contains('rtc-visible')) {
        move(
          tile.querySelector('video'),
          [
            { scale: 0.97, opacity: 0.76 },
            { scale: 1, opacity: 1 },
          ],
          192
        );
        return;
      }
      const dx = before ? before.x - after.x : 0;
      const dy = before
        ? before.y + (before.showingVideo ? 0 : before.avatarOffset) - after.y - after.avatarOffset
        : 0;
      // Move the entire portrait so the initial, voice and light stay
      // centred on the same point. No camera pixels survive the change.
      // When the previous tile showed a camera there was no visible
      // letter. Size the new portrait to that seat, not its hidden badge.
      const startSize = before?.showingVideo ? Math.min(before.w, before.h) * 0.58 : before?.avatar;
      const scale = startSize && after.avatar > 0 ? Math.min(1, startSize / after.avatar) : 0.86;
      const ease = 'cubic-bezier(.29,.31,.33,1)';
      const portrait = tile.querySelector('.rtc-portrait');
      const light = Math.max(0.92, scale);
      move(
        portrait,
        [
          { translate: dx + 'px ' + dy + 'px', scale: light },
          { translate: '0px 0px', scale: 1 },
        ],
        222,
        ease
      );
      // Let the light spread beyond the initial as the seat expands.
      if (portrait && light > scale) {
        for (const child of portrait.children)
          move(child, [{ scale: scale / light }, { scale: 1 }], 222, ease);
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
    // A presentation can move every seat by more than half the viewport.
    // Give that longer path a gentle start and one clock for all layers.
    const presenting = arriving.some((item) => item.to.screen);
    const glide = (el, frames) =>
      presenting ? move(el, frames, 280, 'cubic-bezier(.32,.23,.41,1)') : move(el, frames, 256);
    retained.forEach((item, i) => seat(item, (t) => path(i, t), glide));
  }
  function seat({ view, from, to, entering }, path, glide) {
    const frames = [],
      portrait = [],
      video = [],
      ink = [],
      caption = [];
    const screen = view.classList.contains('rtc-casting');
    const camera =
      screen || view.classList.contains('rtc-visible') || view.classList.contains('rtc-camera-pending');
    const keepPortrait = !screen && (!camera || !from.showingVideo);
    const opening = entering && screen;
    const count = opening ? 40 : 20;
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
      let opacity = 1;
      if (opening) {
        const page = coronaScreenReveal(box, x, y, to.letterbox);
        opacity = page.opacity;
        ink.push({ opacity: page.ink });
        video.push({ scale: page.scale });
      } else {
        if (entering)
          opacity = Math.max(
            0,
            Math.min(1, (box.h - 18) / 42, (box.w - 16) / 42, (x - 0.26) / 0.45, (y - 0.18) / 0.46)
          );
        if (camera) {
          const fit = screen ? Math.min(x, y * to.letterbox) : Math.max(x, y);
          video.push({ scale: Math.min(5, fit / x) + ' ' + Math.min(5, fit / y) });
        }
        if (keepPortrait) {
          // The name moves independently of the camera crop. Compensate
          // its inset inside the scale so the first frame keeps its centre.
          const inset = from.avatarOffset + (to.avatarOffset - from.avatarOffset) * progress;
          portrait.push({
            translate: entering ? '0 0' : '0 ' + (inset / y - to.avatarOffset) + 'px',
            scale: size / x + ' ' + size / y,
          });
        }
      }
      frames.push({ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + x + ',' + y + ')', opacity });
      caption.push({
        scale: Math.min(4, 1 / x) + ' ' + Math.min(4, 1 / y),
        transformOrigin: 'left bottom',
        opacity: Math.max(
          0,
          Math.min(
            1,
            (box.h - 24) / 16,
            (box.w - 40) / 22,
            screen ? (y - 0.64) / 0.22 : (box.w / Math.min(from.w, to.w) - 0.56) / 0.24
          )
        ),
      });
    }
    if (!moving) return;
    glide(view, frames);
    if (opening) glide(view.querySelector('.rtc-display-frame'), ink);
    if (camera) glide(view.querySelector('video'), video);
    if (keepPortrait) for (const child of view.querySelectorAll('.rtc-portrait > *')) glide(child, portrait);
    glide(view.querySelector('.rtc-label'), caption);
    if (camera) {
      const glyphs = caption.map((step) => ({ ...step, transformOrigin: 'center' }));
      for (const icon of view.querySelectorAll('.rtc-focus svg, .rtc-pip svg, [data-rtc="flip"] svg'))
        glide(icon, glyphs);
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
  // Slide two live pages edge to edge, keeping both documents opaque.
  // Never reuse a tile after its presenter leaves or stops sharing.
  function switchPresenters(from, selected) {
    if (from.size !== 1 || !selected?.matches('.rtc-casting.rtc-visible')) return false;
    const [prior, picture] = from.entries().next().value;
    if (picture.reading == null) return false;
    const reverse = picture.reverse?.page === selected ? picture.reverse : {};
    return slidePages(prior, selected, picture.reading, reverse);
  }
  // A tap, a swipe and an interrupted return all use the same seam.
  // Only the foreground page and its controls can receive input.
  function slidePages(prior, selected, reading, options) {
    if (!prior.animate || !selected.animate) return false;
    if (!prior.isConnected || !prior.inert || !prior.classList.contains('rtc-visible')) return false;
    const rail = selected.querySelector('.rtc-zoom')?.offsetHeight;
    if (!rail) return false;
    const slot = { position: 'absolute', inset: '0px', zIndex: 4, clipPath: 'inset(' + rail + 'px 0)' };
    const full = { inset: '0px', backgroundColor: '#090b11' };
    const fit = {
      width: '100%',
      height: '100%',
      paddingBlock: rail + 'px',
      transform: reading || 'none',
      borderRadius: '0px',
    };
    const mark = selected.querySelector('.rtc-presenter-mark');
    const active = mark?.parentElement;
    const source = Array.from(prior.parentElement.children).indexOf(prior);
    const previous = selected.querySelectorAll('.rtc-presenters button')[source];
    if (!active || !previous || previous === active) return false;
    const distance =
      previous.offsetLeft - active.offsetLeft + (previous.offsetWidth - active.offsetWidth) / 2;
    const ratio = (previous.offsetWidth - 18) / Math.max(1, active.offsetWidth - 18);
    const direction = options.direction || (distance > 0 ? 1 : -1);
    // A second tap can reverse a slide while both documents are visible.
    // Resume from the displayed seam and travel only the distance left.
    const start = options.start || 0;
    const remaining = 1 - start;
    const duration = options.scrub ? 1000 : Math.max(options.returning ? 135 : 80, 224 * remaining);
    const glide = options.scrub
      ? 'linear'
      : options.returning
        ? 'cubic-bezier(.16,.76,.26,1)'
        : 'cubic-bezier(.31,.35,.32,1)';
    // Keep the title indicator attached to the same horizontal movement.
    // The pointer and keyboard control the new page from the first frame.
    move(
      mark,
      [
        { translate: distance * remaining + 'px', scale: 1 + (ratio - 1) * remaining + ' 1' },
        { translate: '0px', scale: '1 1' },
      ],
      duration,
      glide
    );
    move(
      prior,
      [
        { ...slot, translate: direction * start * 100 + '%', opacity: 1 },
        { ...slot, translate: direction * 100 + '%', opacity: 1 },
      ],
      duration,
      glide
    );
    move(prior.querySelector('.rtc-display-frame'), [full, full], duration);
    move(prior.querySelector('video'), [fit, fit], duration);
    move(
      selected.querySelector('video'),
      [{ translate: -direction * remaining * 100 + '%' }, { translate: '0%' }],
      duration,
      glide
    );
    slide = {
      from: prior,
      to: selected,
      reading,
      animation: animations.get(prior),
      start,
      direction,
      scrub: options.scrub,
    };
    if (!slide.scrub) syncReading();
    return true;
  }
  function slideDistance() {
    if (!slide) return 0;
    if (slide.scrub) return slide.distance;
    const progress = slide.animation?.effect?.getComputedTiming()?.progress;
    return (1 - slide.start) * (1 - (progress ?? 0));
  }
  // Take over the current position when a second gesture catches the
  // page in flight. No canvas copies or new media players are needed.
  function catchPage(selected) {
    if (!slide || slide.to !== selected) return 0;
    const amount = -slide.direction * slideDistance();
    if (!amount) return 0;
    for (const animation of animations.values()) animation.pause();
    slide.held = true;
    return amount;
  }
  function dragPage(selected, neighbour, amount, reading) {
    if (
      !selected.isConnected ||
      !neighbour?.isConnected ||
      collapsed ||
      destroyed ||
      reduced.matches ||
      document.hidden ||
      !selected.matches('.rtc-reading-screen.rtc-visible')
    )
      return;
    const direction = -Math.sign(amount);
    if (!direction) return stop();
    if (!slide?.scrub || slide.from !== neighbour || slide.to !== selected || slide.direction !== direction) {
      stop();
      if (!slidePages(neighbour, selected, reading, { direction, scrub: true })) return;
      for (const animation of animations.values()) animation.pause();
    }
    slide.distance = Math.min(1, Math.abs(amount));
    // The animation's 1000 ms timeline is a normalized ruler, never played.
    for (const animation of animations.values()) animation.currentTime = (1 - slide.distance) * 1000;
    syncReading();
  }
  function returnPage(animated = true) {
    if (!slide?.scrub && !slide?.held) return;
    const { from, to, direction, reading } = slide;
    const distance = slideDistance();
    stop();
    if (animated && distance > 0 && !reduced.matches && !document.hidden && to.isConnected)
      slidePages(from, to, reading, { direction, start: 1 - distance, returning: true });
  }
  // Scale the tile and its video separately. The shared document keeps
  // its proportions, with the caption and toolbar outside its aperture.
  function focusScreen(view, video, from, to) {
    const a = from.seat,
      b = to.seat,
      outer = [],
      image = [];
    const turning = Math.abs(from.angle) > 0.01 && video.videoWidth && video.videoHeight;
    const naturalH = turning ? (to.w * video.videoHeight) / video.videoWidth : 0;
    const steps = turning ? 48 : 16;
    const duration = turning ? 304 : 256;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps,
        left = 1 - t;
      const sx = (a.w * left + b.w * t) / b.w,
        sy = (a.h * left + b.h * t) / b.h;
      const dx = (a.x - b.x) * left,
        dy = (a.y - b.y) * left;
      let width = (from.w * left + to.w * t) / to.w;
      const shift = ((from.y - a.y) * left + (to.y - b.y) * t) / sy - (to.y - b.y);
      const pan = ((from.x - a.x) * left + (to.x - b.x) * t) / sx - (to.x - b.x);
      if (turning && !from.magnified) {
        // The grid already reserved its caption. Allow for both that
        // inset and the vertical shift while the outer tile shrinks.
        const areaW = Math.max(1, (b.w - 2 * Math.abs(pan)) * sx);
        const areaH = Math.max(1, (to.h - 2 * Math.abs(shift)) * sy);
        width = Math.min(width, coronaTurnFit(to.w, naturalH, from.angle * left, areaW, areaH).scale);
      }
      outer.push({
        zIndex: 4,
        transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')',
      });
      const pose = { translate: pan + 'px ' + shift + 'px', scale: width / sx + ' ' + width / sy };
      if (from.angle) pose.transform = 'rotate(' + from.angle * left + 'deg)';
      image.push(pose);
    }
    const easing = turning ? 'cubic-bezier(.30,.38,.32,1)' : undefined;
    move(view, outer, duration, easing);
    move(video, image, duration, easing);
    const returning = from.reading !== null;
    // Let the page clear the participants before its caption fades in.
    const reveal = returning && turning ? 0.76 : 0.64;
    for (const control of view.querySelectorAll(
      '.rtc-label, .rtc-pip, .rtc-focus, .rtc-presenters, .rtc-zoom'
    )) {
      move(
        control,
        [{ opacity: 0 }, { opacity: 0, offset: reveal }, { opacity: 1 }],
        duration,
        returning ? 'linear' : undefined
      );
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
    if (kind === 'switch' && switchPresenters(from, selected)) return;
    if (kind === 'enter') backdrop(from, selected);
    if (kind === 'exit' && !selected?.isConnected) {
      // The gallery was hidden. Reveal the remaining live windows together
      // at their new positions, never from an old, possibly empty row.
      const show = (element, shift = 8) =>
        move(
          element,
          [
            { opacity: 0.55, translate: '0px ' + shift + 'px' },
            { opacity: 1, translate: '0px 0px' },
          ],
          174,
          'cubic-bezier(.27,.40,.32,1)'
        );
      for (const [view, target] of last) {
        if (target.seat.screen)
          show(view.querySelector('.rtc-display-frame'), Math.min(20, target.seat.h * 0.1));
      }
      show(stage.querySelector('.rtc-faces'));
      return;
    }
    const returning = kind === 'exit' && selected?.matches('.rtc-casting.rtc-visible');
    const turning = returning && Math.abs(from.get(selected)?.angle || 0) > 0.01;
    if (returning) {
      dismissControls(from.get(selected)?.controls);
      const reveal = turning ? 0.57 : 0.34;
      move(
        stage.querySelector('.rtc-faces'),
        [{ opacity: 0 }, { opacity: 0, offset: reveal }, { opacity: 1 }],
        turning ? 252 : 201,
        'linear'
      );
    }
    for (const [view, to] of last) {
      const start = from.get(view);
      const layer = view.querySelector(view.classList.contains('rtc-visible') ? 'video' : '.rtc-portrait');
      if (!layer) continue;
      if (!start) {
        if (kind === 'switch') move(layer, [{ opacity: 0.26 }, { opacity: 1 }], 165, 'ease-out');
        else if (kind === 'exit' && to.seat.screen) {
          // Avoid flashing a thin strip of the neighbouring slide under
          // the header as the foreground presentation turns back.
          const reveal = turning ? 0.57 : 0.4;
          move(
            view,
            [{ opacity: 0 }, { opacity: 0, offset: reveal }, { opacity: 1 }],
            turning ? 292 : 202,
            'linear'
          );
        } else if (kind !== 'exit') move(view, [{ opacity: 0.22 }, { opacity: 1 }], 211);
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
    clearControls();
    if (first) {
      if (kind !== 'grid') {
        mode = kind;
        target = view;
      }
      return;
    }
    first = boxes();
    if (slide) {
      const picture = first.get(slide.to);
      if (picture) {
        picture.reverse = { page: slide.from, start: slideDistance(), direction: -slide.direction };
      }
      clearSlide();
    }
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
    catchPage,
    dragPage,
    returnPage,
    onReading(callback) {
      showReading = callback;
    },
    collapse(value) {
      collapsed = value;
      if (value) stop();
    },
    destroy() {
      destroyed = true;
      stop();
      showReading = null;
      document.removeEventListener('visibilitychange', stop);
      window.removeEventListener('resize', stop);
      reduced.removeEventListener('change', stop);
    },
  };
}
