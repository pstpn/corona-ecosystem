// Use a single render loop per visible sculpture. A 2D renderer handles browsers without WebGL.
function sculpture(host, options = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const lightColor = ringPalette();
  let started = 0;
  let surface = document.createElement('canvas');
  surface.setAttribute('aria-hidden', 'true');
  host.prepend(surface);
  let draw,
    frame = 0,
    last = 0,
    elapsed = 0.48,
    active = true;
  let still = reduced.matches,
    held = false,
    power = 0,
    flash = 0;
  let ax = 0,
    ay = 0,
    x = 0,
    y = 0;
  try {
    draw = makeLight(surface, host, options);
  } catch {
    const replacement = surface.cloneNode();
    surface.replaceWith(replacement);
    surface = replacement;
    draw = drawFallback(surface, host);
  }
  function paint(now) {
    frame = 0;
    if (!active || document.hidden || !host.isConnected) return;
    if (!options.lobby && document.querySelector('#rtc-window[open]')) return;
    if (!still && now - last < 1000 / (options.fps || 26) - 1) return kick();
    const dt = Math.min(0.067, Math.max((now - last) / 1000, 0));
    last = now;
    if (!still) {
      const blend = 1 - Math.exp(-dt * 3.2);
      power += ((held ? 1 : 0) - power) * blend;
      elapsed += dt * (0.27 + power * 0.46);
      flash *= Math.exp(-dt * 3.05);
      x += (ax - x) * blend;
      y += (ay - y) * blend;
    }
    draw(elapsed, x, y, power, flash, lightColor(now, started, dt, held, still));
    if (!still) kick();
  }
  function kick() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  const visible = new IntersectionObserver(([entry]) => {
    active = entry.isIntersecting;
    if (active) kick();
  });
  const resize = new ResizeObserver(kick);
  visible.observe(host);
  resize.observe(host);
  const scope = new AbortController();
  const on = (el, key, fn) => el.addEventListener(key, fn, { signal: scope.signal });
  on(document, 'visibilitychange', () => {
    if (document.hidden && held) mark(false);
    else kick();
  });
  on(document, 'corona-resume', kick);
  const mark = (v) => {
    if (held === v) return;
    if (v) started = performance.now();
    held = v;
    host.classList.toggle('holding', v);
    if (!v) {
      flash = power;
      ax = ay = 0;
    }
    kick();
  };
  on(document, 'corona-pulse', () => {
    if (!still) {
      flash = 0.8;
      kick();
    }
  });
  on(surface, 'webglcontextlost', (e) => {
    e.preventDefault();
    cancelAnimationFrame(frame);
    frame = 0;
  });
  on(surface, 'webglcontextrestored', () => {
    draw = makeLight(surface, host, options);
    kick();
  });
  on(reduced, 'change', () => {
    still = reduced.matches;
    kick();
  });
  on(host, 'pointermove', (e) => {
    const r = host.getBoundingClientRect();
    ax = (2 * (e.clientX - r.left)) / r.width - 1;
    ay = (2 * (e.clientY - r.top)) / r.height - 1;
  });
  on(host, 'contextmenu', (e) => e.preventDefault());
  on(document, 'selectstart', (e) => {
    if (held) e.preventDefault();
  });
  on(host, 'pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    if (e.cancelable) e.preventDefault();
    host.setPointerCapture(e.pointerId);
    mark(true);
  });
  on(host, 'pointerup', (e) => {
    if (!e.isPrimary) return;
    if (held) mark(false);
  });
  on(host, 'pointercancel', (e) => {
    if (e.isPrimary) mark(false);
  });
  on(window, 'blur', () => mark(false));
  on(host, 'lostpointercapture', (e) => {
    if (held && e.target === host) mark(false);
  });
  on(host, 'pointerleave', () => {
    ax = ay = 0;
  });
  kick();
  return {
    destroy() {
      cancelAnimationFrame(frame);
      scope.abort();
      resize.disconnect();
      visible.disconnect();
      surface.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
      surface.remove();
    },
  };
}
