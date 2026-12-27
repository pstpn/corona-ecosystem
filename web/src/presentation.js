'use strict';

// A wide slide leaves space for larger camera seats on a tall phone.
// A phone screen needs that space back as soon as the presenter rotates.
function watchPresentationShape(tile, video) {
  const refresh = () => {
    tile.classList.toggle(
      'rtc-wide-screen',
      video.videoHeight > 0 && video.videoWidth >= video.videoHeight * 1.45
    );
  };
  video.addEventListener('loadedmetadata', refresh);
  video.addEventListener('resize', refresh);
  refresh();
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
    geometry;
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
    render(true, true);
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
    visible = null;
  function paint(value) {
    visible = value;
    const { w, h, tx, ty, rotation, actual, z } = value;
    video.style.transform =
      'translate3d(' + tx + 'px,' + ty + 'px,0) rotate(' + rotation + 'deg) scale(' + actual + ')';
    const label = magnification.format(z) + '×';
    if (reset.textContent !== label) reset.textContent = label;
    locator.hidden = label === '1×';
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
    const w = Math.min(width, height * aspect),
      h = w / aspect;
    const portrait = angle % 180 !== 0;
    const correction = portrait ? Math.min(width / h, height / w) : 1;
    geometry = {
      left: rect.left + rect.width / 2,
      top: rect.top + rect.height / 2,
      width,
      height,
      unturnedW: w,
      unturnedH: h,
      correction,
      imageW: (portrait ? h : w) * correction,
      imageH: (portrait ? w : h) * correction,
    };
  }
  function render(animated = false, rotating = false) {
    if (!geometry || !video) return;
    const { width, height, imageW, imageH, correction } = geometry;
    x = clamp(x, Math.max(0, (imageW * scale - width) / 2));
    y = clamp(y, Math.max(0, (imageH * scale - height) / 2));
    const target = {
      w: imageW * scale,
      h: imageH * scale,
      tx: x,
      ty: y,
      rotation: angle,
      actual: scale * correction,
      z: scale,
    };
    cancelAnimationFrame(progressFrame);
    const from = visible;
    const done = () => {
      paint(target);
      tile.removeAttribute('data-zooming');
      reset.setAttribute('aria-label', tr('Fit to window') + ' · ' + reset.textContent);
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
  function zoom(target, dx = 0, dy = 0) {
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
    if (gesture && !gesture.pinch && scale === 1 && event.type === 'pointerup') {
      const dx = event.clientX - gesture.cx,
        dy = event.clientY - gesture.cy;
      if (Math.abs(dx) > 55 && Math.abs(dx) > 2 * Math.abs(dy)) {
        const candidates = [...choices.querySelectorAll('button')];
        const i = candidates.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
        if (i >= 0 && candidates.length > 1) {
          stopGesture();
          candidates[(i + candidates.length + (dx < 0 ? 1 : -1)) % candidates.length].click();
          return;
        }
      }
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
    if (!active) return;
    stopGesture();
    cancelAnimationFrame(progressFrame);
    progressFrame = 0;
    tile.removeAttribute('data-zooming');
    measure();
    render();
  }
  const observer = window.ResizeObserver ? new ResizeObserver(resize) : null;
  function close() {
    active?.abort();
    observer?.disconnect();
    cancelAnimationFrame(progressFrame);
    progressFrame = 0;
    visible = null;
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
    motion.addEventListener('change', resize, events);
    document.addEventListener('visibilitychange', resize, events);
    observer?.observe(tile);
    resize();
  }
  return { open, close, refresh };
}
