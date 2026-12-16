// The central point follows the real pointer. Only the outer mark is
// attracted to nearby targets, keeping small controls and text selectable.
function pearlPointer() {
  const fine = matchMedia(
    '(any-hover:hover) and (any-pointer:fine) and (prefers-reduced-motion:no-preference) and (forced-colors:none)'
  );
  const pointer = document.createElement('span');
  pointer.className = 'pearl-pointer';
  pointer.setAttribute('aria-hidden', 'true');
  pointer.innerHTML = '<i class="pointer-core"></i><i class="pointer-orbit"></i>';
  const trail = one('.pointer-orbit', pointer);
  const surface = '.field-art,.signal,.sunrise,.artwork';
  const actions =
    'a[href],button:not(:disabled),summary,select:enabled,label[for],input[type="range"]:enabled,[role="button"],[role="tab"],[data-activate]';
  let root = document.body,
    target = null,
    active = null,
    request = 0,
    live = false;
  let x = 0,
    y = 0,
    px = 0,
    py = 0,
    last = 0,
    dirty = true,
    items = [],
    nearest,
    hit,
    beingDragged = false;
  document.body.append(pointer);
  function letGo() {
    if (!target) return;
    target.style.removeProperty('--pull-x');
    target.style.removeProperty('--pull-y');
    delete target.dataset.magnet;
  }
  function hide() {
    if (!live && !target) return;
    cancelAnimationFrame(request);
    request = 0;
    html.classList.remove('has-pearl-pointer');
    pointer.removeAttribute('data-on');
    pointer.removeAttribute('data-press');
    letGo();
    target = nearest = hit = active = null;
    live = beingDragged = false;
    dirty = true;
    last = 0;
  }
  function layer() {
    const open = all('dialog[open]');
    const host = open.at(-1) || document.body;
    if (host !== root) {
      root = host;
      // The top layer keeps the real click point independent of the sheet's
      // entrance transform, scrolling and clipping.
      if (pointer.hasAttribute('popover')) pointer.removeAttribute('popover');
      host.append(pointer);
      if (host !== document.body && typeof pointer.showPopover === 'function') {
        pointer.setAttribute('popover', 'manual');
        pointer.showPopover();
      }
      dirty = true;
    }
  }
  function cacheTargets() {
    const hits = [];
    for (const node of all(actions, root)) {
      if (
        node.matches(surface) ||
        node.closest('[inert],[hidden]') ||
        node.getAttribute('aria-disabled') === 'true'
      )
        continue;
      const r = node.getBoundingClientRect();
      if (
        r.width < 2 ||
        r.height < 2 ||
        r.top > innerHeight + 18 ||
        r.bottom < -18 ||
        r.right < 0 ||
        r.left > innerWidth
      )
        continue;
      hits.push({ node, r });
    }
    items = hits;
    dirty = false;
  }
  function zone() {
    layer();
    const underneath = document.elementFromPoint(x, y);
    if (!underneath || !root.contains(underneath)) return null;
    const widget = underneath.closest(surface);
    if (widget) return { el: widget, style: 'art', x, y };
    if (underneath.closest('textarea,input:not([type="range"]),[contenteditable]'))
      return { style: 'text', x, y };
    let el = underneath.closest(actions);
    if (el?.getAttribute('aria-disabled') === 'true' || el?.disabled) el = null;
    if (underneath.closest(':disabled,[inert]')) return null;
    if (dirty) cacheTargets();
    let min = 15 * 15;
    let box = el?.getBoundingClientRect();
    const actual = !!el;
    if (!el && !beingDragged) {
      for (const row of items) {
        const { r, node } = row;
        if (!node.isConnected) continue;
        const dx = Math.max(0, r.left - x, x - r.right);
        const dy = Math.max(0, r.top - y, y - r.bottom);
        if (dx * dx + dy * dy >= min) continue;
        const cx = Math.min(r.right - 1, Math.max(r.left + 1, x));
        const cy = Math.min(r.bottom - 1, Math.max(r.top + 1, y));
        if (!node.contains(document.elementFromPoint(cx, cy))) continue;
        min = dx * dx + dy * dy;
        el = node;
        box = r;
      }
    }
    if (!el) return null;
    const dx = box.left + box.width * 0.5 - x,
      dy = box.top + box.height * 0.5 - y;
    const force = (actual ? 1 : 1 - Math.sqrt(min) / 15) * (beingDragged ? 0.3 : 1);
    const power = 0.58;
    const pull = (distance, size) => Math.tanh(distance / Math.min(43, Math.max(14, size * 0.31))) * force;
    const width = actual ? Math.min(44, Math.max(29, box.height * 0.9)) : 31;
    const bias = actual ? 20 : 28;
    return {
      el,
      style: actual ? 'action' : 'near',
      x: x + pull(dx, box.width) * power * bias,
      y: y + pull(dy, box.height) * power * bias,
      width,
    };
  }
  function paint(now) {
    request = 0;
    if (!live) return;
    const moved = active || dirty;
    if (moved) {
      hit = zone();
      active = null;
    }
    const next = hit?.el;
    if (next !== target) {
      letGo();
      target = next;
      if (target) target.dataset.magnet = hit.style === 'art' ? 'art' : 'button';
    }
    const state = hit?.style || 'rest';
    if (moved && target && state !== 'art') {
      // Pull only the label and icon toward the pointer. The actual hit
      // rectangle stays in place even at the edge of a small button.
      const k = state === 'near' ? 0.09 : 0.21;
      target.style.setProperty('--pull-x', ((x - hit.x) * k).toFixed(2) + 'px');
      target.style.setProperty('--pull-y', ((y - hit.y) * k).toFixed(2) + 'px');
    }
    if (pointer.dataset.on !== state) pointer.dataset.on = state;
    const dt = Math.max(0.001, Math.min(0.06, (now - last) / 1000));
    const a = last ? 1 - Math.exp(-dt * (state === 'action' ? 24 : 33)) : 1;
    last = now;
    const tx = hit?.x ?? x,
      ty = hit?.y ?? y;
    px += (tx - px) * a;
    py += (ty - py) * a;
    const dx = px - x,
      dy = py - y;
    const distance = Math.hypot(dx, dy);
    if (distance > 38) {
      px = x + (dx * 38) / distance;
      py = y + (dy * 38) / distance;
    }
    const angle = Math.atan2(py - y, px - x);
    const stretch = Math.min(0.19, distance * 0.005);
    trail.style.transform =
      'translate3d(' +
      (px - x) +
      'px,' +
      (py - y) +
      'px,0) rotate(' +
      angle +
      'rad) scale(' +
      (1 + stretch) +
      ',' +
      (1 - stretch * 0.66) +
      ') rotate(' +
      -angle +
      'rad)';
    const radius = hit?.width || 31;
    if (nearest !== radius) {
      nearest = radius;
      pointer.style.setProperty('--mag-width', radius + 'px');
    }
    if (Math.abs(px - tx) + Math.abs(py - ty) > 0.14) run();
  }
  function run() {
    if (live && !request) request = requestAnimationFrame(paint);
  }
  function reset() {
    dirty = true;
    run();
  }
  function follow(e) {
    if (e.pointerType !== 'mouse' || !fine.matches) return hide();
    if (e.clientX < 0 || e.clientY < 0) return hide();
    if (!live) {
      live = true;
      layer();
      html.classList.add('has-pearl-pointer');
      px = e.clientX;
      py = e.clientY;
      pointer.dataset.on = 'rest';
    }
    x = e.clientX;
    y = e.clientY;
    pointer.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    active = true;
    run();
  }
  document.addEventListener('pointermove', follow, { passive: true, capture: true });
  document.addEventListener(
    'pointerdown',
    (e) => {
      follow(e);
      if (live) {
        pointer.dataset.press = '';
        beingDragged = true;
        reset();
      }
    },
    true
  );
  document.addEventListener(
    'pointerup',
    (e) => {
      if (!live) return;
      beingDragged = false;
      pointer.removeAttribute('data-press');
      follow(e);
      reset();
    },
    true
  );
  document.addEventListener('pointerout', (e) => {
    if (!e.relatedTarget && !beingDragged) hide();
  });
  document.addEventListener('pointercancel', hide);
  document.addEventListener('dragstart', hide);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', reset, { passive: true, capture: true });
  document.addEventListener('layer-change', () => {
    layer();
    reset();
  });
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', reset);
  fine.addEventListener('change', hide);
  new MutationObserver(reset).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden', 'open', 'inert'],
  });
  new ResizeObserver(reset).observe(document.body);
}
pearlPointer();
