'use strict';

// Navigate only the photos that were in the originating list, in its current
// order. A filtered Drive or a conversation should not open the entire space.
function photoSequence(file, origin) {
  const section = origin?.closest('#files, #log, .recent, .chat-context, .message-context');
  if (!section) return [file];
  const images = new Map(S.files.filter(isPicture).map((item) => [item.id, item]));
  const list = $$('[data-action=file]', section)
    .map((node) => images.get(Number(node.dataset.id)))
    .filter(Boolean);
  return list.includes(file) ? [...new Set(list)] : [file];
}

function showPhoto(file, origin) {
  const firstFrame = origin && $('img', origin)?.getBoundingClientRect();
  const files = photoSequence(file, origin);
  const conversation = origin?.closest('#log, .message-context');
  const posts = new Map();
  for (const row of conversation ? $$('.message:has(.photo)', conversation) : []) {
    const message = messageForAction(Number(row.dataset.msg));
    if (message) posts.set(message.file, message);
  }
  show(
    file.name,
    `<div class="photo-stage"><div class="photo-notice" role="status"></div></div>
     <div class="photo-actions picker" id="photo-actions" hidden></div>
     <footer>${tool('photo-prev', tr('Previous photo'), 'left')}<span aria-live="polite"></span>${tool('photo-next', tr('Next photo'), 'right')}</footer>`,
    'media-dialog photo-viewer'
  );
  const scope = new AbortController();
  const header = $('header', modal);
  const title = $('#modal-heading');
  header.prepend($('[data-action=close]', header));
  const caption = document.createElement('div');
  caption.className = 'photo-caption';
  const metadata = document.createElement('small');
  title.replaceWith(caption);
  caption.append(title, metadata);
  title.focus({ preventScroll: true });
  header.insertAdjacentHTML(
    'beforeend',
    tool('photo-zoom', tr('Zoom in'), 'zoomIn') + tool('photo-more', tr('File actions'), 'dots')
  );
  const zoom = $('[data-action=photo-zoom]', header);
  const more = $('[data-action=photo-more]', header);
  const menu = $('.photo-actions', modal);
  const stage = $('.photo-stage', modal);
  const notice = $('.photo-notice', stage);
  const footer = $('footer', modal);
  // Stand alongside the header. The scrolling body clips anything below
  // the full-size image and cannot own the paging controls.
  modal.append(footer);
  if (posts.size) contextMessages.set($('.modal-body', modal), [...posts.values()]);
  const prev = $('[data-action=photo-prev]', footer);
  const next = $('[data-action=photo-next]', footer);
  const shade = $('#modal-shade');
  more.setAttribute('aria-controls', menu.id);
  footer.hidden = files.length < 2;
  let index = files.indexOf(file),
    view,
    timer;

  function toolsVisible(visible) {
    for (const el of [header, footer]) el.inert = !visible;
    modal.toggleAttribute('data-immersive', !visible);
  }
  function options(visible) {
    if (visible) view?.cancelTap();
    menu.hidden = !visible;
    more.setAttribute('aria-expanded', String(visible));
    if (visible) $('a', menu).focus({ preventScroll: true });
  }
  const adjacent = (direction) => files[index + direction];
  function change(delta, incoming) {
    const current = files[index + delta];
    if (!current) return;
    index += delta;
    view?.stop(false);
    clearTimeout(timer);
    toolsVisible(true);
    options(false);
    prev.disabled = index === 0;
    next.disabled = index === files.length - 1;
    $('span', footer).textContent = index + 1 + ' / ' + files.length;
    title.textContent = current.name;
    const author = person(current.user).name;
    metadata.textContent = [author, bytes(current.size)].join(' · ');
    metadata.title = [author, day(current.created), bytes(current.size)].join(' · ');
    const message = posts.get(current.id);
    menu.innerHTML = `<small>${esc(metadata.title)}</small>
        ${message ? button('message-options', tr('Message actions'), 'chat', 'bare', message.id) : ''}
        <a download="${esc(current.name)}" href="${fileURL(current.id)}">${icon('download', 18)} ${tr('Download')}</a>
        ${button('file-link', tr('Copy link'), 'link', 'bare', current.id)}
        ${allows(current) ? button('delete-file', tr('Delete file'), 'trash', 'bare red', current.id) : ''}`;
    zoom.disabled = true;
    notice.replaceChildren();
    timer = setTimeout(() => {
      notice.textContent = tr('Loading…');
    }, 220);
    const image = incoming?.image || new Image();
    image.className = 'large-photo';
    image.removeAttribute('aria-hidden');
    image.removeAttribute('style');
    image.alt = current.name;
    image.draggable = false;
    const active = () => !scope.signal.aborted && image.isConnected;
    const ready = () => {
      if (!active()) return;
      clearTimeout(timer);
      notice.replaceChildren();
      zoom.disabled = false;
      view.ready(delta, incoming?.offset);
    };
    image.onerror = () => {
      if (!active()) return;
      clearTimeout(timer);
      image.hidden = true;
      notice.innerHTML =
        esc(tr('Photo unavailable')) + button('retry-photo', tr('Try again'), 'retry', 'quiet');
    };
    const source = origin?.isConnected && Number(origin.dataset.id) === current.id ? $('img', origin) : null;
    stage.replaceChildren(image, notice);
    view = photoViewport(stage, image, source, zoom, shade, {
      firstFrame: current === file ? firstFrame : null,
      change,
      adjacent,
      toggleTools: () => toolsVisible(header.inert),
      menu,
    });
    if (incoming && image.complete && image.naturalWidth) ready();
    else {
      image.onload = ready;
      if (!incoming || image.complete) image.src = fileURL(current.id, true);
    }
  }
  prev.onclick = () => change(-1);
  next.onclick = () => change(1);
  more.onclick = () => options(menu.hidden);
  zoom.onclick = () => view.toggle();
  modal.addEventListener(
    'click',
    (event) => {
      if (event.target.closest('[data-action=retry-photo]')) change(0);
      if (!more.contains(event.target) && !menu.contains(event.target)) options(false);
    },
    { signal: scope.signal }
  );
  modal.addEventListener(
    'keydown',
    (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const key = event.key;
      if (key === 'Tab') toolsVisible(true);
      if (!menu.hidden) {
        if (key !== 'Escape') return;
        options(false);
        more.focus({ preventScroll: true });
      } else if (key === '+' || key === '=') view.step(1.5);
      else if (key === '-') view.step(1 / 1.5);
      else if (key === '0') view.step(0);
      else if (key === 'ArrowLeft' || key === 'ArrowRight') change(key === 'ArrowLeft' ? -1 : 1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    { signal: scope.signal, capture: true }
  );
  change(0);
  disposeDialog = (closing) => {
    clearTimeout(timer);
    scope.abort();
    view.stop(closing);
    modal.removeAttribute('data-immersive');
  };
}

function photoViewport(
  stage,
  image,
  source,
  control,
  shade,
  { change, adjacent, toggleTools, menu, firstFrame }
) {
  const scope = new AbortController();
  const pointers = new Map();
  const on = (type, fn) => stage.addEventListener(type, fn, { signal: scope.signal });
  const clamp = (n, max) => Math.min(max, Math.max(-max, n));
  const transform = (x, y, k) => 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + k + ')';
  let box, fit, gesture, animation, entrance, lastTap, tapTimer;
  let neighbor;
  let scale = 1,
    x = 0,
    y = 0,
    focusX = 0,
    focusY = 0;

  // Remember the point of interest in image coordinates, including when a
  // whole axis currently fits and its pan is temporarily clamped to zero.
  function layout() {
    box = stage.getBoundingClientRect();
    if (!box.width || !box.height || !image.naturalWidth) return;
    fit = presentationFit(box.width, box.height, image.naturalWidth / image.naturalHeight, 0);
    image.style.width = fit.imageW + 'px';
    image.style.height = fit.imageH + 'px';
    draw();
  }
  function draw() {
    x = clamp(-focusX * fit.imageW * scale, Math.max(0, (fit.imageW * scale - box.width) / 2));
    y = clamp(-focusY * fit.imageH * scale, Math.max(0, (fit.imageH * scale - box.height) / 2));
    image.style.transform = transform(x, y, scale);
    const enlarged = scale > 1;
    if (control.getAttribute('aria-pressed') !== String(enlarged)) {
      control.title = enlarged ? tr('Zoom out') : tr('Zoom in');
      control.setAttribute('aria-label', control.title);
      control.setAttribute('aria-pressed', String(enlarged));
      control.innerHTML = icon(enlarged ? 'zoomOut' : 'zoomIn');
      stage.classList.toggle('zoomed', enlarged);
    }
  }
  function animate(from, to, duration = sheetMotion.time('transition')) {
    animation?.cancel();
    if (sheetMotion.moves())
      animation = image.animate([from, to], { duration, easing: sheetMotion.ease, fill: 'backwards' });
  }
  function thumbnail(start) {
    const rect = source?.isConnected ? source.getBoundingClientRect() : start;
    if (!rect?.width || rect.bottom < 0 || rect.top > innerHeight) return null;
    const k = Math.max(rect.width / fit.imageW, rect.height / fit.imageH);
    const dx = Math.max(0, (fit.imageW - rect.width / k) / 2);
    const dy = Math.max(0, (fit.imageH - rect.height / k) / 2);
    return {
      translate:
        rect.left +
        rect.width / 2 -
        box.left -
        box.width / 2 +
        'px ' +
        (rect.top + rect.height / 2 - box.top - box.height / 2) +
        'px',
      scale: String(k),
      clipPath: 'inset(' + dy + 'px ' + dx + 'px round ' + 18 / k + 'px)',
    };
  }
  function resetPointers() {
    pointers.clear();
    clearNeighbor();
    gesture = null;
    clearTimeout(tapTimer);
    lastTap = null;
  }
  const resize = new ResizeObserver(() => {
    if (
      !fit ||
      (stage.clientWidth === Math.round(box.width) && stage.clientHeight === Math.round(box.height))
    )
      return;
    resetPointers();
    animation?.cancel();
    entrance?.cancel();
    shade.style.removeProperty('opacity');
    layout();
  });
  function zoom(target, px = 0, py = 0) {
    if (!fit) return;
    const start = getComputedStyle(image).transform;
    focusX = target > 1 ? clamp((px - x) / (fit.imageW * scale), 0.5) : 0;
    focusY = target > 1 ? clamp((py - y) / (fit.imageH * scale), 0.5) : 0;
    scale = Math.min(5, Math.max(1, target));
    draw();
    animate({ transform: start }, { transform: image.style.transform });
  }
  function point() {
    const [a, b = a] = pointers.values();
    return {
      px: (a.x + b.x - box.width) / 2 - box.left,
      py: (a.y + b.y - box.height) / 2 - box.top,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }
  function begin(afterPinch = false) {
    if (pointers.size > 1) {
      clearNeighbor();
      shade.style.removeProperty('opacity');
      draw();
    }
    const origin = point();
    gesture = { ...origin, scale, x, y, last: null, axis: afterPinch ? 'pan' : '', speed: 0, dx: 0, dy: 0 };
  }
  // Only request the neighboring image after a deliberate horizontal pull.
  // The same element carries on from the release point when the page turns.
  function clearNeighbor() {
    neighbor?.image.remove();
    neighbor = null;
  }
  function slide(dx) {
    const direction = -Math.sign(dx);
    if (neighbor?.direction !== direction) clearNeighbor();
    const file = direction && adjacent(direction);
    if (!file) {
      const recoil = Math.sign(dx) * Math.min(box.width * 0.15, Math.abs(dx) * 0.32);
      image.style.transform = transform(recoil, 0, 1);
      return;
    }
    if (!neighbor) {
      const preview = new Image();
      preview.className = 'photo-neighbor';
      preview.alt = '';
      preview.setAttribute('aria-hidden', 'true');
      preview.src = fileURL(file.id, true);
      stage.append(preview);
      neighbor = { direction, image: preview };
    }
    const distance = clamp(dx, box.width + 12);
    neighbor.offset = direction * (box.width + 12) + distance;
    neighbor.image.style.transform = transform(neighbor.offset, 0, 1);
    image.style.transform = transform(distance, 0, 1);
  }
  on('pointerdown', (event) => {
    if (!fit || event.button || pointers.size === 2 || !menu.hidden) return;
    clearTimeout(tapTimer);
    if (animation?.playState === 'running') {
      const current = new DOMMatrixReadOnly(getComputedStyle(image).transform);
      if (scale > 1 && current.a >= 1) {
        scale = current.a;
        x = current.e;
        y = current.f;
        focusX = -x / (scale * fit.imageW);
        focusY = -y / (scale * fit.imageH);
      }
      animation.cancel();
      draw();
    }
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    begin();
  });
  on('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const p = point(),
      g = gesture;
    const dx = p.px - g.px,
      dy = p.py - g.py;
    if (!g.axis) {
      if (pointers.size === 1 && Math.hypot(dx, dy) < 7) return;
      g.axis = pointers.size === 2 || scale > 1 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'page' : 'close';
    }
    const dt = event.timeStamp - g.last;
    if (g.last && dt > 0) g.speed = (g.axis === 'page' ? dx - g.dx : dy - g.dy) / dt;
    g.last = event.timeStamp;
    g.dx = dx;
    g.dy = dy;
    if (g.axis === 'pan') {
      scale =
        pointers.size === 2
          ? Math.min(5, Math.max(1, (g.scale * p.distance) / Math.max(1, g.distance)))
          : g.scale;
      const ratio = scale / g.scale;
      if (fit.imageW * scale > box.width || pointers.size === 2)
        focusX = clamp((ratio * (g.px - g.x) - p.px) / (fit.imageW * scale), 0.5);
      if (fit.imageH * scale > box.height || pointers.size === 2)
        focusY = clamp((ratio * (g.py - g.y) - p.py) / (fit.imageH * scale), 0.5);
      if (scale === 1) focusX = focusY = 0;
      draw();
    } else if (g.axis === 'page') {
      slide(dx);
    } else {
      const distance = Math.max(0, dy);
      image.style.transform = transform(0, distance, 1);
      shade.style.opacity = String(1 - Math.min(0.85, distance / box.height));
    }
  });
  function end(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) {
      begin(true);
      return;
    }
    const g = gesture;
    gesture = null;
    const up = event.type === 'pointerup';
    const speed = up && event.timeStamp - g.last < 50 ? g.speed : 0;
    if (!g.axis && up) {
      if (
        lastTap &&
        event.timeStamp - lastTap.time < 300 &&
        Math.hypot(g.px - lastTap.x, g.py - lastTap.y) < 32
      ) {
        lastTap = null;
        zoom(scale > 1 ? 1 : 2.5, g.px, g.py);
      } else {
        lastTap = { time: event.timeStamp, x: g.px, y: g.py };
        tapTimer = setTimeout(toggleTools, 300);
      }
      return;
    }
    lastTap = null;
    if (g.axis === 'close' && up && g.dy > 10 && speed > -0.3 && (g.dy > box.height * 0.25 || speed > 0.65)) {
      closeModal();
      return;
    }
    if (
      g.axis === 'page' &&
      up &&
      Math.abs(g.dx) > 10 &&
      Math.sign(g.dx) * speed > -0.3 &&
      (Math.abs(g.dx) > box.width * 0.22 || Math.abs(speed) > 0.65)
    ) {
      const incoming = neighbor;
      neighbor = null;
      change(g.dx > 0 ? -1 : 1, incoming);
      if (scope.signal.aborted) return;
    }
    if (neighbor) {
      const { image: preview, direction } = neighbor;
      neighbor = null;
      if (sheetMotion.moves()) {
        const exit = preview.animate(
          [
            { transform: preview.style.transform },
            { transform: transform(direction * (box.width + 12), 0, 1) },
          ],
          { duration: sheetMotion.time('transition'), easing: sheetMotion.ease }
        );
        exit.onfinish = exit.oncancel = () => preview.remove();
      } else preview.remove();
    }
    const start = image.style.transform;
    draw();
    if (start !== image.style.transform) animate({ transform: start }, { transform: image.style.transform });
    if (shade.style.opacity && sheetMotion.moves()) {
      const reset = shade.animate([{ opacity: shade.style.opacity }, { opacity: 1 }], {
        duration: sheetMotion.time('transition'),
        easing: sheetMotion.ease,
      });
      scope.signal.addEventListener('abort', () => reset.cancel(), { once: true });
      reset.onfinish = () => reset.cancel();
    }
    shade.style.removeProperty('opacity');
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(type, end);
  return {
    cancelTap() {
      clearTimeout(tapTimer);
      lastTap = null;
    },
    toggle: () => zoom(scale > 1 ? 1 : 2.5),
    step: (factor) => zoom(scale * factor),
    ready(delta, offset) {
      layout();
      resize.observe(stage);
      if (!fit) return;
      const from = !delta && thumbnail(firstFrame);
      // Keep the opening separate from the drag and zoom transform so
      // touching the photo midway does not snap it to full size.
      if (from && sheetMotion.moves())
        entrance = image.animate(
          [from, { translate: '0px 0px', scale: '1', clipPath: 'inset(0px 0px round 0px)' }],
          { duration: 248, easing: sheetMotion.ease }
        );
      else if (delta)
        animate(
          {
            transform: transform(offset ?? delta * 36, 0, 1),
            opacity: offset === undefined ? 0.4 : 1,
          },
          { transform: image.style.transform, clipPath: 'inset(0px 0px round 0px)', opacity: 1 }
        );
    },
    stop(closing) {
      scope.abort();
      resize.disconnect();
      resetPointers();
      const target = closing && fit && scale === 1 && thumbnail();
      if (target) {
        const style = getComputedStyle(image);
        const start = {
          transform: style.transform,
          translate: style.translate,
          scale: style.scale,
          clipPath: style.clipPath === 'none' ? 'inset(0px 0px round 0px)' : style.clipPath,
        };
        animate(start, { ...target, transform: 'none' }, sheetMotion.time('response'));
      } else animation?.cancel();
      entrance?.cancel();
      if (!closing) shade.style.removeProperty('opacity');
    },
  };
}
