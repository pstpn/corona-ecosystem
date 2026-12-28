'use strict';

// A wide slide leaves space for larger camera seats on a tall phone.
// A phone screen needs that space back as soon as the presenter rotates.
function watchPresentationShape(tile, video, beforeChange) {
  // Reserve the usual landscape slot while metadata is in flight.
  // A temporary mute must not resize six camera seats underneath it.
  tile.classList.add('rtc-wide-screen');
  const refresh = () => {
    if (!video.videoWidth || !video.videoHeight) return;
    const wide = video.videoWidth >= video.videoHeight * 1.45;
    if (wide === tile.classList.contains('rtc-wide-screen')) return;
    if (tile.isConnected) beforeChange?.();
    tile.classList.toggle('rtc-wide-screen', wide);
  };
  video.addEventListener('loadedmetadata', refresh);
  video.addEventListener('resize', refresh);
  refresh();
}

// A viewport can briefly fit one axis in full when the phone turns. Keep
// each scroll fraction even then, so turning back recovers the same column.
function presentationFit(width, height, aspect, angle) {
  const w = Math.min(width, height * aspect),
    h = w / aspect;
  const turned = angle % 180 !== 0;
  const correction = turned ? Math.min(width / h, height / w) : 1;
  return {
    width,
    height,
    unturnedW: w,
    unturnedH: h,
    correction,
    imageW: (turned ? h : w) * correction,
    imageH: (turned ? w : h) * correction,
  };
}

function presentationCrop(area, angle, scale, scroll) {
  const w = area.imageW * scale,
    h = area.imageH * scale;
  return {
    w,
    h,
    tx: scroll.x * Math.max(0, (w - area.width) / 2),
    ty: scroll.y * Math.max(0, (h - area.height) / 2),
    rotation: angle,
    actual: scale * area.correction,
    z: scale,
  };
}

function presentationTransform({ tx, ty, rotation, actual }) {
  return 'translate3d(' + tx + 'px,' + ty + 'px,0) rotate(' + rotation + 'deg) scale(' + actual + ')';
}

// A shared screen is a live surface. Move the actual video, never a bitmap
// copy. Zoom, pan and rotation stay local and never change what is sent.
function presentationViewer(stage, glyph, select, movement) {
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
    geometry;
  const fingers = new Map();
  const scroll = { x: 0, y: 0 };
  // Keep the reading position for each live presentation only while
  // switching tabs. Store coordinates, never a frame or a media stream.
  let positions = new WeakMap();
  function savedPosition(view) {
    const saved = positions.get(view);
    if (!saved) return null;
    const media = view.querySelector('video');
    const aspect = media.videoWidth / media.videoHeight;
    if (
      !Number.isFinite(aspect) ||
      media.srcObject?.id !== saved.id ||
      Math.abs(aspect / saved.aspect - 1) > 0.02
    )
      return null;
    return saved;
  }
  function savedCrop(view) {
    const saved = savedPosition(view);
    if (!saved || !geometry) return null;
    const area = presentationFit(geometry.width, geometry.height, saved.aspect, saved.angle);
    return presentationCrop(area, saved.angle, saved.scale, saved.scroll);
  }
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
    render({ animated: true, rotating: true });
  });
  const locator = document.createElement('span');
  locator.className = 'rtc-viewport-map';
  locator.setAttribute('aria-hidden', 'true');
  locator.append(document.createElement('i'));
  toolbar.append(locator);
  // Paint position, readout and crop guide from a single clock. Using an
  // independent CSS animation for the image put the number one frame ahead.
  const magnification = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  let progressFrame = 0,
    visible = null,
    incomingReading = null;
  movement?.onReading((view) => {
    incomingReading = view ? savedCrop(view) || { z: 1 } : null;
    if (visible && geometry) readout(incomingReading || visible);
  });
  function paint(value) {
    visible = value;
    video.style.transform = presentationTransform(value);
    readout(incomingReading || value);
  }
  let shownScale;
  function readout({ w, h, tx, ty, z }) {
    if (z !== shownScale) {
      shownScale = z;
      const label = magnification.format(z) + '×';
      if (reset.textContent !== label) reset.textContent = label;
      locator.hidden = label === '1×';
    }
    if (locator.hidden) return;
    const rx = Math.min(1, geometry.width / w),
      ry = Math.min(1, geometry.height / h);
    const fx = Math.max(0, Math.min(1 - rx, (1 - rx) / 2 - tx / w));
    const fy = Math.max(0, Math.min(1 - ry, (1 - ry) / 2 - ty / h));
    locator.firstChild.style.transform =
      'translate(' + 100 * fx + '%,' + 100 * fy + '%) scale(' + rx + ',' + ry + ')';
  }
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
    geometry = presentationFit(width, height, aspect, angle);
    geometry.left = rect.left + rect.width / 2;
    geometry.top = rect.top + rect.height / 2;
  }
  function render({ animated = false, rotating = false, restore = false } = {}) {
    if (!geometry || !video) return;
    const { width, height, imageW, imageH } = geometry;
    if (!restore) {
      const dx = (imageW * scale - width) / 2;
      const dy = (imageH * scale - height) / 2;
      if (dx > 0) scroll.x = clamp(x / dx, 1);
      if (dy > 0) scroll.y = clamp(y / dy, 1);
      if (scale === 1) scroll.x = scroll.y = 0;
    }
    const target = presentationCrop(geometry, angle, scale, scroll);
    x = target.tx;
    y = target.ty;
    cancelAnimationFrame(progressFrame);
    const from = visible;
    const done = () => {
      paint(target);
      tile.removeAttribute('data-zooming');
      const label = tr('Fit to window') + ' · ' + reset.textContent;
      if (reset.getAttribute('aria-label') !== label) reset.setAttribute('aria-label', label);
      progressFrame = 0;
    };
    if (animated && from && !motion.matches && !document.hidden) {
      const start = performance.now(),
        duration = rotating ? 275 : 200;
      tile.dataset.zooming = '';
      const frame = (at) => {
        const progress = Math.max(0, (at - start) / duration);
        if (progress >= 1 || motion.matches) {
          done();
          return;
        }
        const t = rotating ? progress * progress * (3 - 2 * progress) : 1 - (1 - progress) ** 3;
        const visual = {};
        for (const key of Object.keys(target)) visual[key] = from[key] + (target[key] - from[key]) * t;
        // A diagonal can be wider than either endpoint of a turn. Fit the
        // live document at the current angle, including interrupted turns.
        if (from.rotation !== angle) {
          const fit = coronaTurnFit(geometry.unturnedW, geometry.unturnedH, visual.rotation, width, height);
          visual.actual = visual.z * fit.scale;
          visual.w = visual.actual * fit.across;
          visual.h = visual.actual * fit.down;
          visual.tx = clamp(visual.tx, Math.max(0, (visual.w - width) / 2));
          visual.ty = clamp(visual.ty, Math.max(0, (visual.h - height) / 2));
        }
        paint(visual);
        progressFrame = requestAnimationFrame(frame);
      };
      progressFrame = requestAnimationFrame(frame);
    } else done();
    // Disabling the focused button can send keyboard input to the page
    // instead of the viewer. Keep reset and Escape reachable at both ends.
    const focused = document.activeElement;
    if ((scale <= 1 && focused === smaller) || (scale >= 5 && focused === larger)) {
      reset.focus({ preventScroll: true });
    }
    smaller.disabled = scale <= 1;
    larger.disabled = scale >= 5;
    tile.classList.toggle('rtc-magnified', scale > 1);
  }
  function zoom(target, dx = 0, dy = 0, animated = true) {
    if (!video) return;
    stopGesture();
    measure();
    if (arguments.length === 1 && geometry) {
      // Keep the edge you are reading across repeated button presses.
      // Free panning and pinching still use their own points of interest.
      const pinned = (offset, image, viewport) => {
        const extent = image * scale;
        if (extent <= viewport) return -extent / 2;
        if (Math.abs(Math.abs(offset) - (extent - viewport) / 2) < 0.5)
          return (-Math.sign(offset) * viewport) / 2;
        return 0;
      };
      dx = pinned(x, geometry.imageW, geometry.width);
      dy = pinned(y, geometry.imageH, geometry.height);
    }
    const next = Math.max(1, Math.min(5, target));
    x = dx + ((x - dx) * next) / scale;
    y = dy + ((y - dy) * next) / scale;
    scale = next;
    render({ animated });
  }
  function pointers() {
    const [a, b] = fingers.values();
    return {
      cx: b ? (a.x + b.x) / 2 : a.x,
      cy: b ? (a.y + b.y) / 2 : a.y,
      d: b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 1,
    };
  }
  function adjacent(direction) {
    const buttons = choices.querySelectorAll('button');
    if (buttons.length < 2) return null;
    const current = Array.from(buttons).findIndex((b) => b.getAttribute('aria-pressed') === 'true');
    if (current < 0) return null;
    const index = (current + direction + buttons.length) % buttons.length;
    const view = stage.querySelectorAll('.rtc-screens .rtc-tile.rtc-casting')[index];
    const crop = savedCrop(view);
    return { button: buttons[index], view, reading: crop && presentationTransform(crop) };
  }
  function start(afterPinch = false) {
    const pinch = fingers.size > 1;
    const paging = !pinch && !afterPinch && scale === 1 && choices.childElementCount > 1;
    const origin = paging ? (movement?.catchPage(tile) || 0) * geometry.width : 0;
    gesture = { ...pointers(), scale, x, y, origin, paging, moved: afterPinch, pinch };
  }
  function stopGesture() {
    movement?.returnPage(false);
    fingers.clear();
    gesture = null;
    lastTap = null;
  }
  function press(event) {
    if (event.button !== 0 || event.target.closest('button,.rtc-zoom,.rtc-presenters') || fingers.size >= 2)
      return;
    measure();
    if (!geometry) return;
    if (event.pointerType === 'mouse' && scale === 1 && choices.childElementCount < 2) return;
    // Grabbing a partially enlarged document starts at the displayed
    // position rather than jumping to the end of the pending zoom.
    if (progressFrame && visible && visible.rotation === angle) {
      scale = visible.z;
      x = visible.tx;
      y = visible.ty;
      render();
    }
    if (fingers.size) movement?.returnPage(false);
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    tile.setPointerCapture?.(event.pointerId);
    start();
    if (gesture.pinch) lastTap = null;
    gesture.time = event.timeStamp;
    gesture.lastX = event.clientX;
  }
  function dragPresentation(initial, event) {
    const dx = event.clientX - initial.cx,
      dy = event.clientY - initial.cy;
    initial.horizontal ??= Math.abs(dx) > 1.4 * Math.abs(dy);
    if (!initial.horizontal) return;
    const distance = clamp(initial.origin + dx, geometry.width);
    const sign = Math.sign(distance);
    if (sign !== initial.sign) {
      initial.sign = sign;
      initial.neighbour = adjacent(-sign);
    }
    const dt = event.timeStamp - initial.time;
    if (dt > 0) initial.velocity = (event.clientX - initial.lastX) / dt;
    initial.lastX = event.clientX;
    initial.time = event.timeStamp;
    initial.distance = distance;
    movement?.dragPage(tile, initial.neighbour?.view, distance / geometry.width, initial.neighbour?.reading);
  }
  function drag(event) {
    if (!fingers.has(event.pointerId) || !gesture || !geometry) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { cx, cy, d } = pointers(),
      initial = gesture;
    if (!initial.pinch && !initial.moved && Math.hypot(cx - initial.cx, cy - initial.cy) < 5) return;
    initial.moved = true;
    if (initial.paging) return dragPresentation(initial, event);
    const ratio = d / initial.d;
    scale = Math.max(1, Math.min(5, initial.scale * ratio));
    x = cx - geometry.left + ((initial.x - initial.cx + geometry.left) * scale) / initial.scale;
    y = cy - geometry.top + ((initial.y - initial.cy + geometry.top) * scale) / initial.scale;
    render();
  }
  function lift(event) {
    if (event.type === 'lostpointercapture' && event.target !== event.currentTarget) return;
    if (!fingers.delete(event.pointerId)) return;
    if (fingers.size) {
      start(true);
      return;
    }
    if (gesture?.paging) {
      const step = gesture;
      const distance = Math.abs(step.distance || 0);
      const velocity = event.timeStamp - step.time < 90 ? (step.velocity || 0) * step.sign : 0;
      const commit = distance >= Math.min(115, geometry.width * 0.22) || (distance >= 24 && velocity > 0.45);
      if (event.type === 'pointerup' && step.neighbour?.button.isConnected && commit && velocity > -0.5) {
        // Leave the seam in place. The normal selection transition
        // adopts it and travels only the remaining distance.
        gesture = lastTap = null;
        if (event.pointerType !== 'mouse') lastFinger = event.timeStamp;
        step.neighbour.button.click();
        return;
      }
      movement?.returnPage();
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
      render({ animated: true });
    } else if (scale === 1 && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      const next = adjacent(k === 'ArrowLeft' ? -1 : 1);
      if (!next) return;
      next.button.click();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function resize() {
    if (!active) return;
    stopGesture();
    cancelAnimationFrame(progressFrame);
    progressFrame = 0;
    tile.removeAttribute('data-zooming');
    measure();
    render({ restore: true });
  }
  function sourceResize() {
    // A detail request often replaces 540p with 720p during the first
    // gesture. Equal proportions leave all coordinates unchanged.
    if (geometry && video?.videoHeight) {
      const ratio = video.videoWidth / video.videoHeight;
      if (Math.abs((ratio * geometry.unturnedH) / geometry.unturnedW - 1) < 0.002) return;
    }
    resize();
  }
  function viewportResize(entries) {
    if (!tile || !entries.some((entry) => entry.target === tile)) return;
    // The observer also reports the initial size asynchronously. A new
    // drag may already be in progress on the freshly selected page.
    if (
      geometry &&
      tile.clientWidth === geometry.width &&
      tile.clientHeight - 2 * toolbar.offsetHeight === geometry.height
    )
      return;
    resize();
  }
  const observer = window.ResizeObserver ? new ResizeObserver(viewportResize) : null;
  function close(switching = false) {
    if (!switching) positions = new WeakMap();
    else if (tile?.isConnected && geometry && video.videoHeight && video.videoWidth) {
      positions.set(tile, {
        id: video.srcObject?.id,
        aspect: video.videoWidth / video.videoHeight,
        scale,
        angle: angle % 360,
        scroll: { ...scroll },
      });
    }
    active?.abort();
    observer?.disconnect();
    cancelAnimationFrame(progressFrame);
    progressFrame = 0;
    visible = incomingReading = null;
    tile?.removeAttribute('data-zooming');
    stopGesture();
    if (video) video.style.removeProperty('transform');
    tile?.classList.remove('rtc-magnified', 'rtc-reading-screen');
    toolbar.remove();
    // The labels may finish their exit animation. Release their references
    // to the old presenters and players as soon as the viewer closes.
    for (const choice of choices.children) choice.onclick = null;
    choices.remove();
    delete choices.dataset.list;
    scale = 1;
    angle = 0;
    x = y = 0;
    scroll.x = scroll.y = 0;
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
    if (gesture?.paging) stopGesture();
    choices.dataset.list = signature;
    choices.replaceChildren();
    for (const item of items) {
      const label = item.dataset.title;
      const element = document.createElement(items.length > 1 ? 'button' : 'strong');
      const title = document.createElement('span');
      title.className = 'rtc-presenter-name';
      title.textContent = label;
      element.append(title);
      element.title = label;
      if (items.length > 1) {
        element.type = 'button';
        element.setAttribute('aria-pressed', String(item === tile));
        if (item === tile) {
          const mark = document.createElement('span');
          mark.className = 'rtc-presenter-mark';
          mark.setAttribute('aria-hidden', 'true');
          element.append(mark);
        }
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
    } else if (current) tile.querySelector('.rtc-focus')?.focus({ preventScroll: true });
  }
  function open(next) {
    if (next === tile) {
      refresh();
      return;
    }
    const switching = !!next?.parentElement?.classList.contains('rtc-screens');
    close(switching);
    if (!switching) return;
    tile = next;
    tile.classList.add('rtc-reading-screen');
    video = tile.querySelector('video');
    active = new AbortController();
    const events = { signal: active.signal };
    tile.append(choices, toolbar);
    const saved = savedPosition(tile);
    if (saved) {
      angle = saved.angle;
      scale = saved.scale;
      Object.assign(scroll, saved.scroll);
    }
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
        if (!e.target.closest('video')) return;
        if (e.ctrlKey && e.cancelable) {
          measure();
          if (!geometry) return;
          e.preventDefault();
          zoom(
            scale * Math.exp(-e.deltaY * 0.01),
            e.clientX - geometry.left,
            e.clientY - geometry.top,
            false
          );
          return;
        }
        if (scale <= 1) return;
        e.preventDefault();
        x -= e.deltaX;
        y -= e.deltaY;
        render();
      },
      { ...events, passive: false }
    );
    tile.addEventListener('keydown', keys, events);
    video.addEventListener('resize', sourceResize, events);
    motion.addEventListener('change', resize, events);
    document.addEventListener('visibilitychange', resize, events);
    observer?.observe(tile);
    resize();
  }
  return { open, close, refresh };
}
