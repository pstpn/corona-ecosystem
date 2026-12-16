// Visible time is local to each illustration. A background tab, a covered
// canvas or a reduced-motion preference never needs a continuous frame loop.
function kineticSurface(node, draw, label) {
  const view = { time: 0, x: 0.5, pressure: 0, echo: 0 };
  let frame = 0,
    last = 0,
    visible = false,
    pointer,
    aim = 0.5,
    kick = 0;
  const active = () => visible && !document.hidden;
  function refresh() {
    if (!frame && active()) frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    frame = 0;
    if (!active()) return;
    const held = pointer !== undefined;
    if (!reduce.matches && now - last < (held || view.echo > 0.12 ? 24 : 40) - 1) return refresh();
    const dt = Math.min(0.067, (now - last) / 1000);
    last = now;
    if (reduce.matches) {
      view.pressure = Number(held);
      view.x = aim;
      view.echo = view.time = 0;
    } else {
      view.pressure += (Number(held) - view.pressure) * (1 - Math.exp(-dt * 6));
      view.x += (aim - view.x) * (1 - Math.exp(-dt * 8));
      view.time += dt * (1 + view.pressure * 0.66);
      view.echo = kick * Math.exp(-dt * 2.45);
      kick = view.echo;
    }
    draw(view, now);
    if (!reduce.matches) refresh();
  }
  function position(e) {
    if (reduce.matches && pointer === undefined) return;
    const box = node.getBoundingClientRect();
    aim = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    if (reduce.matches) refresh();
  }
  function press(id) {
    if (pointer !== undefined) return;
    pointer = id;
    node.classList.add('holding');
    refresh();
  }
  function release(e) {
    if (pointer === undefined || (e?.pointerId !== undefined && e.pointerId !== pointer)) return;
    if (e?.type === 'pointerup' || e?.type === 'keyup') kick = Math.max(0.4, view.pressure);
    pointer = undefined;
    node.classList.remove('holding');
    refresh();
  }
  node.addEventListener('pointermove', position);
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || pointer !== undefined) return;
    press(e.pointerId);
    node.setPointerCapture(e.pointerId);
    position(e);
  });
  node.addEventListener('pointerleave', () => {
    if (pointer === undefined) aim = 0.5;
  });
  node.addEventListener('contextmenu', (e) => e.preventDefault());
  node.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) {
      aim = 0.5;
      press('key');
    }
  });
  node.addEventListener('keyup', (e) => {
    if (pointer === 'key' && (e.key === ' ' || e.key === 'Enter')) release(e);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'])
    node.addEventListener(event, release);
  window.addEventListener('blur', release);
  function resume() {
    if (!active()) {
      release();
      cancelAnimationFrame(frame);
      frame = last = 0;
    } else refresh();
  }
  const translate = () => node.setAttribute('aria-label', say(...label));
  translate();
  document.addEventListener('site-language', translate);
  document.addEventListener('visibilitychange', resume);
  reduce.addEventListener('change', refresh);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    resume();
  }).observe(node);
  new ResizeObserver(refresh).observe(node);
  return refresh;
}

// A grazing view of the ring. Arcs start and finish on the limb, with
// their height and the point of strongest light controlled independently.
function sunrise() {
  const node = one('.sunrise'),
    canvas = one('canvas', node);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const tau = Math.PI * 2;
  const random = (seed) => {
    const n = Math.sin(seed * 19.713) * 15739.48;
    return n - Math.floor(n);
  };
  const dust = Array.from({ length: 880 }, (_, i) => [
    random(i),
    random(i + 888),
    random(i * 5 + 13),
    random(i + 3200),
  ]);
  function paint({ time: t, x, pressure, echo }) {
    const w = node.clientWidth,
      h = node.clientHeight;
    if (!w || !h) return;
    const d = Math.min(devicePixelRatio || 1, 2, Math.sqrt(1360000 / (w * h)));
    const W = Math.round(w * d),
      H = Math.round(h * d);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const reach = 0.31 + 0.53 * pressure;
    const focus = 0.5 + (x - 0.5) * reach + 0.06 * Math.sin(t * 0.36) * (1 - pressure);
    const rim = (u) => h * (0.53 + 2.64 * (u - 0.5) ** 2 - pressure * 0.065 + echo * 0.048);
    const light = (u) => Math.exp(-92 * (u - focus) ** 2);
    const haze = (u, a, b, color) => {
      ctx.save();
      ctx.translate(u * w, rim(u));
      ctx.rotate(Math.atan((5.28 * (u - 0.5) * h) / w));
      ctx.scale(a, b);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(61,101,181,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    };
    ctx.globalCompositeOperation = 'lighter';
    haze(0.5, w * 0.58, h * 0.52, 'rgba(125,162,228,0.22)');
    haze(focus, w * 0.22, h * 0.37, 'rgba(135,184,255,0.34)');
    haze(focus, w * 0.105, h * 0.18, '#e3edff8f');
    ctx.fillStyle = '#d1e4ff';
    for (const [u, a, b, c] of dust) {
      const travel = (a + t * (0.012 + 0.026 * b)) % 1;
      const size = 0.38 + 1.32 * c ** 5;
      const height = travel ** 2 * (0.24 + 0.24 * light(u)) * (0.73 + b * 0.43);
      ctx.globalAlpha = (1 - travel) * (0.09 + 0.6 * b);
      ctx.fillRect((u + 0.008 * Math.sin(t + tau * c)) * w, rim(u) - height * h, size, size);
    }
    const strands = w < 600 ? 80 : 132;
    const steps = Math.ceil(w / 3);
    const samples = Array.from({ length: steps + 1 }, (_, j) => {
      const u = j / steps;
      const heat = light(u);
      const wave = Math.sin(17 * u - t * 0.6) * Math.sin(8 * u + t * 0.4);
      const flare = Math.exp(-540 * (u - focus + 0.053 * Math.sin(t * 0.29)) ** 2);
      const height = 0.02 + wave ** 2 * 0.064 + 0.062 * heat + 0.09 * flare + pressure * 0.14 * heat;
      const arc = Math.exp(-700 * (Math.abs(u - focus) - (1 - echo) * 0.45) ** 2) * echo;
      return [u, rim(u), height + arc * 0.105, 32 * u + Math.sin(23 * u + t * 0.4) + t * 0.27, heat];
    });
    ctx.lineWidth = 0.7;
    for (let i = 0; i < strands; i++) {
      const f = i / strands,
        phase = tau * f;
      const radius = 0.1 + 0.9 * random(i * 37);
      ctx.beginPath();
      for (const [u, y, amp, angle, heat] of samples) {
        const a = angle + phase;
        const flow = 0.54 + 0.42 * Math.cos(a) + 0.14 * Math.sin(2 * a + phase * 3 + t * 0.2);
        const rise = amp * flow * radius;
        const dx = (0.46 * Math.sin(a) + (u - focus) * 0.8) * h * rise;
        ctx.lineTo(u * w + dx, y - h * (rise + 0.006 * Math.sin(82 * u - phase + t) * (1 + heat)));
      }
      ctx.strokeStyle = i % 4 ? '#99bfff' : '#f8f6ff';
      ctx.globalAlpha = 0.06 + radius * 0.09;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.beginPath();
    ctx.moveTo(0, rim(0));
    ctx.quadraticCurveTo(w / 2, 2 * rim(0.5) - rim(0), w, rim(1));
    ctx.lineTo(w, h + 5);
    ctx.lineTo(0, h + 5);
    ctx.closePath();
    const edge = ctx.createLinearGradient(0, 0, w, 0);
    edge.addColorStop(0, '#1d334b');
    edge.addColorStop(focus, '#f5fbff');
    edge.addColorStop(1, '#263458');
    ctx.fillStyle = '#08090e';
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalCompositeOperation = 'lighter';
    haze(focus, w * 0.17, h * 0.1, '#d7eaff66');
    haze(focus, w * 0.074, h * 0.045, '#ffffffcf');
    ctx.globalCompositeOperation = 'source-over';
  }
  kineticSurface(node, paint, ['Hold to lift the corona', 'Удерживайте, чтобы поднять корону']);
}
sunrise();

// Move the physical control only a few pixels. The cursor's center stays
// at the real pointer position, including while a button is held.
function magneticPointer() {
  const fine = matchMedia(
    '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)'
  );
  const cursor = document.createElement('span');
  cursor.className = 'sun-pointer';
  cursor.setAttribute('aria-hidden', 'true');
  document.body.append(cursor);
  const fields = '.field-art, .signal, .sunrise, .tour-frame .artwork';
  const actions = '.site-head .brand, .hero .actions a, .nav a, .arrow-link, .wordmark, #path-tabs button';
  let target = null,
    frame = 0,
    x = 0,
    y = 0,
    box;
  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    cursor.removeAttribute('data-on');
    if (!target) return;
    target.removeAttribute('data-magnet');
    target.style.removeProperty('--pull-x');
    target.style.removeProperty('--pull-y');
    target = null;
  }
  function pull() {
    frame = 0;
    if (!target?.isConnected) return reset();
    if (cursor.dataset.on === 'button') {
      const dx = (x - box.left) / box.width - 0.5;
      const dy = (y - box.top) / box.height - 0.5;
      target.style.setProperty('--pull-x', (dx * 8).toFixed(2) + 'px');
      target.style.setProperty('--pull-y', (dy * 6).toFixed(2) + 'px');
    }
    cursor.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  }
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!fine.matches || e.pointerType !== 'mouse') return reset();
      const next = e.target.closest(fields + ',' + actions);
      if (!next) return reset();
      if (next !== target) {
        reset();
        target = next;
        box = target.getBoundingClientRect();
        cursor.dataset.on = target.matches(fields) ? 'art' : 'button';
        target.dataset.magnet = cursor.dataset.on;
      }
      x = e.clientX;
      y = e.clientY;
      if (!frame) frame = requestAnimationFrame(pull);
    },
    { passive: true }
  );
  document.addEventListener('pointerout', (e) => {
    if (target && !target.contains(e.relatedTarget)) reset();
  });
  document.addEventListener('keydown', reset);
  window.addEventListener('scroll', reset, { passive: true });
  window.addEventListener('blur', reset);
  window.addEventListener('resize', reset);
  fine.addEventListener('change', reset);
}
magneticPointer();
