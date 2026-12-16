// Illustration time is independent of page time. Measure only when layout changes.
function kineticSurface(node, draw, label) {
  const view = {
    time: 0,
    x: 0.5,
    y: 0.5,
    pressure: 0,
    echo: 0,
    trail: 1,
    width: 0,
    height: 0,
    scale: 1,
    approach: 0,
    origin: 0.5,
  };
  const canvas = one('canvas', node);
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return () => {};
  let frame = 0,
    last = 0,
    seen = false,
    down,
    ax = 0.5,
    ay = 0.5,
    hover = false,
    pulse = 0,
    step = 0,
    at = 0,
    skip = false,
    expensive = 0;
  let measured = false;
  const ready = () => seen && !document.hidden && !document.querySelector('dialog[open]');
  function request() {
    if (!frame && seen && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function size() {
    view.width = node.clientWidth;
    view.height = node.clientHeight;
    if (!view.width || !view.height) return false;
    const maxPixels = node.classList.contains('sunrise') ? 960000 : 1160000;
    view.scale = Math.min(2, devicePixelRatio || 1, Math.sqrt(maxPixels / (view.width * view.height)));
    const width = Math.round(view.width * view.scale),
      height = Math.round(view.height * view.scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(width / view.width, 0, 0, height / view.height, 0, 0);
    measured = true;
    return true;
  }
  function tick(now) {
    frame = 0;
    if (!ready() || (!measured && !size())) return;
    if (!reduce.matches && last && (now - last < 7 || (skip && now - last < 28))) {
      request();
      return;
    }
    const dt = last ? Math.min(0.064, Math.max(0, (now - last) / 1000)) : 1 / 60;
    last = now;
    const freeze = reduce.matches;
    const held = down !== undefined;
    const lean = freeze ? 1 : 1 - Math.exp(-dt * 12.5);
    view.x += (ax - view.x) * lean;
    view.y += (ay - view.y) * lean;
    view.approach += (Number(!freeze && (hover || held)) - view.approach) * lean;
    view.pressure += (Number(held) - view.pressure) * (freeze ? 1 : 1 - Math.exp(-dt * (held ? 9 : 5.8)));
    if (freeze) {
      view.time = 0;
      view.trail = 1;
      view.echo = 0;
    } else {
      view.time += dt * (1 + 0.79 * view.pressure + 0.22 * view.approach);
      view.trail = Math.min(1, view.trail + dt * 0.88);
      view.echo = pulse * (1 - view.trail) ** 2;
    }
    const before = performance.now();
    ctx.clearRect(0, 0, view.width, view.height);
    draw(ctx, view, now, freeze);
    const duration = performance.now() - before;
    if (!freeze) {
      expensive = expensive * 0.94 + duration * 0.06;
      if (++step > 36) {
        // Allow a longer interval only when the drawing commands alone
        // consume most of a 60 Hz frame over a sustained interval.
        if (expensive > 12) skip = true;
        if (expensive < 7) skip = false;
        step = 0;
      }
      request();
    }
  }
  function aim(e) {
    if (down !== undefined && down !== e.pointerId) return;
    const box = node.getBoundingClientRect();
    ax = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    ay = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
    hover = e.pointerType === 'mouse';
    if (reduce.matches && down !== undefined) request();
  }
  function press(id) {
    if (down !== undefined) return;
    down = id;
    at = performance.now();
    node.classList.add('holding');
    request();
  }
  function finish(e) {
    if (down === undefined || (e?.pointerId !== undefined && down !== e.pointerId)) return;
    if (e?.type === 'pointerup' || e?.type === 'keyup') {
      pulse = Math.max(0.56, view.pressure, Math.min(1, (performance.now() - at) / 500));
      view.origin = ax;
      view.trail = 0;
    }
    down = undefined;
    if (!hover) {
      ax = 0.5;
      ay = 0.5;
    }
    node.classList.remove('holding');
    request();
  }
  node.addEventListener('pointermove', aim, { passive: true });
  node.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || down !== undefined) return;
    aim(e);
    press(e.pointerId);
    node.setPointerCapture(e.pointerId);
  });
  node.addEventListener('pointerleave', () => {
    hover = false;
    if (down === undefined) ax = ay = 0.5;
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'])
    node.addEventListener(name, finish);
  // A swipe scrolls as usual. A deliberate hold can be played vertically.
  node.addEventListener(
    'touchmove',
    (event) => {
      if (
        down !== undefined &&
        event.touches.length === 1 &&
        performance.now() - at > 190 &&
        event.cancelable
      )
        event.preventDefault();
    },
    { passive: false }
  );
  node.addEventListener('contextmenu', (e) => e.preventDefault());
  node.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) {
        ax = ay = 0.5;
        press('key');
      }
    }
  });
  node.addEventListener('keyup', (e) => {
    if (down === 'key' && (e.key === ' ' || e.key === 'Enter')) finish(e);
  });
  node.addEventListener('click', (e) => {
    if (!e.detail && down === undefined) {
      pulse = 0.88;
      view.origin = 0.5;
      view.trail = 0;
      request();
    }
  });
  const reset = () => {
    if (!ready()) {
      finish();
      last = 0;
      cancelAnimationFrame(frame);
      frame = 0;
    } else request();
  };
  window.addEventListener('blur', finish);
  document.addEventListener('visibilitychange', reset);
  document.addEventListener('layer-change', reset);
  const relabel = () => node.setAttribute('aria-label', say(...label));
  relabel();
  document.addEventListener('site-language', relabel);
  new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1].isIntersecting;
    reset();
  }).observe(node);
  const resize = () => {
    measured = false;
    request();
  };
  new ResizeObserver(resize).observe(node);
  reduce.addEventListener('change', () => {
    last = 0;
    view.trail = 1;
    request();
  });
  return request;
}

// A pressure gesture tightens the paths around the point of contact.
// Cache lighting brushes, then update just the geometry and travelling light.
const fullTurn = Math.PI * 2;
const waveClamp = (x) => Math.min(1, Math.max(0, x));
const waveMix = (a, b, u) => a + (b - a) * u;
const bell = (n) => Math.exp(-n * n);
const waveHues = ['#79c3ff', '#5b9ef3', '#d8eaff', '#b5adff', '#a18fee'];
function lightBrush(rgb) {
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 128;
  const brush = stamp.getContext('2d'),
    wash = brush.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, alpha] of [
    [0, 1],
    [0.04, 0.91],
    [0.12, 0.64],
    [0.25, 0.36],
    [0.48, 0.13],
    [0.74, 0.032],
    [1, 0],
  ])
    wash.addColorStop(at, 'rgba(' + rgb + ',' + alpha + ')');
  brush.fillStyle = wash;
  brush.fillRect(0, 0, 128, 128);
  return stamp;
}
const brushColors = {
  blue: '102,162,255',
  white: '226,240,255',
  violet: '147,125,255',
};
const brushes = Object.create(null);
function shine(ctx, key, x, y, rx, ry, intensity, rotation = 0) {
  if (intensity <= 0.002 || rx < 0.2 || ry < 0.2) return;
  brushes[key] ??= lightBrush(brushColors[key]);
  ctx.globalAlpha = Math.min(1, intensity);
  if (rotation) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.drawImage(brushes[key], -rx, -ry, rx * 2, ry * 2);
    ctx.restore();
  } else ctx.drawImage(brushes[key], x - rx, y - ry, rx * 2, ry * 2);
}
function illumination(c, w, h, hues) {
  const gradient = c.createLinearGradient(0, 0, w, h * 0.16);
  hues.forEach((v, i) => gradient.addColorStop(i / (hues.length - 1), v));
  return gradient;
}
function sampleNoise(seed) {
  const n = Math.sin(seed * 41.423) * 17535.735;
  return n - Math.floor(n);
}
function atoms(count) {
  return Array.from({ length: count }, (_, i) => [
    sampleNoise(i + 12),
    sampleNoise(i + 449),
    sampleNoise(i + 973),
    sampleNoise(i + 1220),
  ]);
}
function flash(c, x, y, amp, kind, tilt = 0) {
  shine(c, kind, x, y, 66 * amp, 43 * amp, 0.62);
  shine(c, 'white', x, y, 22 * amp, 12 * amp, 0.91, tilt);
  shine(c, 'white', x, y, 5.4 * amp, 4.7 * amp, 1);
  shine(c, 'white', x, y, 44 * amp, 2.4 * amp, 0.7, tilt);
}
function movingCrest(v, u) {
  const dx = Math.abs(u - v.origin);
  return v.echo * bell((dx - v.trail * 0.93) * 18);
}
// A curve's shape is computed once for every horizontal sample. The
// trigonometric addition rule shares the result across all strands.
function ribbon() {
  const columns = Array.from({ length: 223 }, () => new Float32Array(9));
  const flecks = atoms(512);
  let end = 0,
    fill,
    stamp = '';
  return (ctx, v, relay) => {
    const { width: w, height: h, time: t, pressure: p, approach: m, x, y } = v;
    const narrow = w < 650;
    if (stamp !== w + '/' + h) {
      end = one('.signal-node.left').offsetWidth * 0.5 + 2;
      fill = illumination(ctx, w, h, waveHues);
      stamp = w + '/' + h;
    }
    const length = w - end * 2;
    if (length <= 0) return;
    const rawCount = Math.ceil(length / (narrow ? 3.5 : 6.4));
    const steps = Math.max(74, Math.min(columns.length - 1, rawCount));
    const d = length / steps,
      base = h * 0.5;
    const peak = Math.min(h * 0.42, length * 0.36);
    const focus = waveClamp((x * w - end) / length),
      brightness = 1 + 0.6 * p;
    const offset = -h * 0.16 * relay;
    for (let j = 0; j <= steps; j++) {
      const u = j / steps,
        q = columns[j];
      const envelope = Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.73);
      const touch = bell((u - focus) * 6.7),
        pull = touch * m;
      const waist = 1 - relay * bell(10 * (u - 0.5));
      const flow = 2 * Math.PI * u - t * 0.84;
      const crest = movingCrest(v, u);
      const path = 1.13 * Math.sin(flow * 0.88 + t * 0.38);
      const theta =
        fullTurn * u * 1.55 + path + t * 0.63 + 0.52 * Math.sin(10.2 * u - t * 0.64) + 0.52 * p * touch;
      const breadth = 0.67 + 0.16 * Math.cos(17 * u - t * 0.78) + 0.09 * Math.sin(u * 9 + t * 0.58);
      q[0] = end + u * length;
      q[1] =
        base +
        offset * envelope ** 4 +
        peak * envelope * waist * (0.134 * Math.sin(flow * 1.6) + pull * (y - 0.5) * 0.51);
      q[2] = envelope * waist * peak * breadth * (1 - 0.78 * p * touch + 0.13 * crest);
      q[3] = Math.sin(theta);
      q[4] = Math.cos(theta);
      q[5] = 0.165 * Math.cos(u * 11.4 + t * 0.81);
      q[6] = 0.133 * Math.sin(2.6 * theta + t * 0.28);
      q[7] = Math.sin(2.5 * theta - t * 0.35);
      q[8] = Math.cos(2.5 * theta - t * 0.35);
    }
    ctx.globalCompositeOperation = 'lighter';
    const center = columns[Math.floor(steps / 2)][1];
    shine(ctx, 'blue', w * 0.32, h * 0.49, length * 0.43, h * 0.61, 0.19);
    shine(ctx, 'violet', w * 0.72, h * 0.52, length * 0.42, h * 0.58, 0.15);
    shine(ctx, 'white', w / 2, center, 190, 108, 0.14 * relay);
    ctx.strokeStyle = fill;
    const count = narrow ? 34 : 51;
    const phaseAt = (n) => n * fullTurn + 0.3 * Math.sin(n * fullTurn * 2 - t * 0.32) + t * 0.29;
    const shapeAt = (a, b, c, k, q) =>
      q[1] + q[2] * ((q[3] * a + q[4] * b) * 0.8 + q[5] * k + q[6] * c + (q[7] * b + q[8] * c) * 0.114);
    function strand(n, alpha, weight, phaseOffset = 0) {
      const theta = phaseAt(n) + phaseOffset;
      const a = Math.cos(theta),
        b = Math.sin(theta),
        c = Math.sin(theta * 3.1),
        k = 2 * n - 1;
      ctx.beginPath();
      for (let j = 0; j <= steps; j++) {
        const q = columns[j];
        ctx.lineTo(q[0], shapeAt(a, b, c, k, q));
      }
      ctx.lineWidth = weight;
      ctx.globalAlpha = Math.min(1, alpha * brightness);
      ctx.stroke();
    }
    // A soft low-frequency layer under the hairlines.
    for (let j = 0; j < 6; j++) strand((j + 0.5) / 6, 0.026, narrow ? 6 : 11);
    for (let j = 0; j < count; j++) {
      const n = j / (count - 1);
      const light = 0.5 + 0.5 * Math.cos(n * 4 * Math.PI + t * 0.55);
      strand(n, 0.125 + 0.245 * light ** 3, narrow ? 0.88 : 0.95);
    }
    for (let j = 0; j < 4; j++) {
      const phase = t * 0.42 + j * 1.51;
      strand(0.09 + j * 0.245, 0.072, 3, phase);
      strand(0.09 + j * 0.245, 0.46, 1.05, phase);
    }
    ctx.fillStyle = '#bad8ff';
    const dustCount = narrow ? 125 : 342;
    for (let i = 0; i < dustCount; i++) {
      const [a, b, c, z] = flecks[i],
        u = (a + t * (0.034 + 0.055 * b) * (i % 2 ? 1 : -1) + Math.ceil(t * 0.1)) % 1;
      const slot = u * steps,
        j = Math.min(steps - 1, Math.floor(slot)),
        mix = slot - j;
      const q = columns[j],
        next = columns[j + 1];
      const size = 0.5 + 1.15 * c ** 4;
      ctx.globalAlpha = 0.09 + (0.21 + 0.38 * z) * Math.sin(Math.PI * u);
      ctx.fillRect(
        end + u * length,
        waveMix(q[1], next[1], mix) + waveMix(q[2], next[2], mix) * (2 * b - 1) * (0.87 + z * 0.55),
        size,
        size
      );
    }
    for (let i = 0; i < 5; i++) {
      const sign = i % 2 ? 1 : -1;
      const u = (i * 0.217 + sign * t * (0.18 + i * 0.016) + Math.ceil(t * 0.4) + 1) % 1;
      const index = u * steps,
        j = Math.min(steps - 1, Math.floor(index)),
        q = columns[j];
      const a = phaseAt((i + 0.4) / 5);
      const pos = (col) => shapeAt(Math.cos(a), Math.sin(a), Math.sin(3.1 * a), (2 * (i + 0.4)) / 5 - 1, col);
      const y0 = pos(q),
        y1 = pos(columns[j + 1]);
      flash(
        ctx,
        end + u * length,
        waveMix(y0, y1, index - j),
        (0.49 + 0.28 * Math.sin(Math.PI * u)) * (narrow ? 0.68 : 1),
        i % 2 ? 'blue' : 'white',
        Math.atan2(y1 - y0, d)
      );
    }
    if (m > 0.01 || v.echo > 0.01) {
      const k = steps * focus,
        j = Math.min(steps - 1, Math.floor(k)),
        fx = end + focus * length,
        fy = waveMix(columns[j][1], columns[j + 1][1], k - j);
      shine(ctx, 'blue', fx, fy, 80 + 126 * p, 64 + 80 * p, 0.19 * m + 0.56 * p + 0.31 * v.echo);
      if (p > 0.008) flash(ctx, fx, fy, p * 1.25, 'blue');
      if (v.echo > 0.03)
        for (const sign of [-1, 1]) {
          const u = v.origin + sign * 0.93 * v.trail;
          if (u > 0 && u < 1)
            flash(ctx, end + u * length, columns[Math.round(u * steps)][1], v.echo * 1.7, 'blue');
        }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };
}

// A grazing projection of the pearl ring. The limb, filament samples and
// dust coordinates are stored between frames. Only the changing phase moves.
function sunrise() {
  const target = one('.sunrise');
  let stars,
    columns,
    strands,
    stamp = '',
    gradient,
    beam;
  kineticSurface(
    target,
    (ctx, v) => {
      stars ??= atoms(540);
      columns ??= Array.from({ length: 233 }, () => new Float32Array(9));
      strands ??= atoms(64);
      const { width: w, height: h, time: t, x, pressure: p, echo, approach: m } = v;
      const focus = 0.5 + 0.072 * Math.sin(t * 0.71) * (1 - m) + (0.5 + 0.42 * p) * (x - 0.5) * m;
      const narrow = w < 650,
        steps = Math.min(232, Math.max(92, Math.ceil(w / 6.4)));
      const lo = 0.51;
      const curve = 2.66;
      const rim = (u) => h * (lo + curve * (u - 0.5) ** 2 - p * 0.081 + 0.032 * echo);
      const angle = Math.atan((2 * curve * (focus - 0.5) * h) / w);
      if (stamp !== w + '/' + h) {
        gradient = illumination(ctx, w, h, waveHues);
        beam = illumination(ctx, w, h, ['#101724', waveHues[1], '#f4f9ff', waveHues[3], '#0c0f1b']);
        stamp = w + '/' + h;
      }
      ctx.globalCompositeOperation = 'lighter';
      shine(ctx, 'blue', w * 0.5, rim(0.5), w * 0.73, h * 0.57, 0.32);
      shine(ctx, 'blue', focus * w, rim(focus), w * 0.3, h * 0.39, 0.56, angle);
      shine(ctx, 'white', focus * w, rim(focus), w * 0.14, h * 0.135, 0.88, angle);
      const count = narrow ? 23 : 37;
      const phase = t * 0.94;
      const lift = h * (0.09 + 0.13 * p);
      for (let i = 0; i <= steps; i++) {
        const q = columns[i],
          u = i / steps;
        const hotspot = bell((u - focus) * 6);
        const extra = movingCrest(v, u);
        const loop = 33 * u + 1.53 * Math.sin(16 * u - t * 0.48) + phase;
        q[0] = w * u;
        q[1] = rim(u);
        q[2] =
          h * (0.018 + 0.046 * (0.5 + 0.5 * Math.sin(23 * u + t)) ** 2 + 0.081 * extra) +
          (lift + h * 0.079 * Math.sin(21 * u - phase) ** 2) * hotspot;
        q[3] = Math.sin(loop);
        q[4] = Math.cos(loop);
        q[5] = Math.sin(2 * loop);
        q[6] = Math.cos(2 * loop);
        q[7] = Math.sin(76 * u - 1.6 * t);
        q[8] = Math.cos(76 * u - 1.6 * t);
      }
      ctx.fillStyle = '#cee5ff';
      for (let i = 0; i < (narrow ? 188 : 463); i++) {
        const [u, z, a, mag] = stars[i];
        const travel = (z + t * (0.032 + 0.043 * a)) % 1;
        const r = travel * travel;
        const size = 0.49 + mag ** 4 * 1.32;
        ctx.globalAlpha = (1 - travel) * (0.22 + 0.58 * mag);
        ctx.fillRect(
          w * (u + 0.013 * Math.sin(t + mag * 6.28)),
          rim(u) - r * h * (0.225 + 0.21 * bell((u - focus) * 8)),
          size,
          size
        );
      }
      ctx.strokeStyle = gradient;
      for (let i = 0; i < count; i++) {
        const n = i / count;
        const a = fullTurn * n;
        const ca = Math.cos(a),
          sa = Math.sin(a),
          c2 = Math.cos(a * 5),
          s2 = Math.sin(a * 5);
        const r = 0.15 + 0.96 * strands[i][0];
        ctx.globalAlpha = 0.104 + 0.092 * strands[i][2];
        ctx.lineWidth = i % 7 === 0 ? 1.06 : 0.71;
        ctx.beginPath();
        for (let j = 0; j <= steps; j++) {
          const q = columns[j];
          const high = q[4] * ca - q[3] * sa,
            width = q[3] * ca + q[4] * sa;
          const dy =
            q[2] * (0.65 + 0.54 * high + 0.135 * (q[5] * c2 + q[6] * s2)) * r +
            h * 0.006 * (q[7] * ca + q[8] * sa);
          const py = q[1] - dy;
          ctx.lineTo(q[0] + width * dy * 0.58, py);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.beginPath();
      ctx.moveTo(0, rim(0));
      ctx.quadraticCurveTo(w / 2, 2 * rim(0.5) - rim(0), w, rim(1));
      ctx.lineTo(w, h + 6);
      ctx.lineTo(0, h + 6);
      ctx.closePath();
      ctx.fillStyle = '#06070d';
      ctx.fill();
      ctx.strokeStyle = beam;
      ctx.lineWidth = 1.35;
      ctx.stroke();
      ctx.globalCompositeOperation = 'lighter';
      shine(ctx, 'white', focus * w, rim(focus), w * 0.154, h * 0.118, 0.61, angle);
      shine(ctx, 'white', focus * w, rim(focus), w * 0.058, h * 0.036, 0.92, angle);
      flash(ctx, focus * w, rim(focus), 1.2 + 0.8 * p, 'blue', angle);
      for (const dir of [-1, 1]) {
        const u = waveClamp(focus + dir * 0.52 * v.trail);
        flash(ctx, u * w, rim(u), v.echo * 1.8, 'blue', Math.atan((2 * curve * (u - 0.5) * h) / w));
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    },
    ['Hold to lift the corona', 'Удерживайте, чтобы поднять корону']
  );
}
sunrise();
