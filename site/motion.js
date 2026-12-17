// Illustration time is independent of page time. Measure only when layout changes.
function kineticSurface(node, draw, label, motion) {
  const { initialTime = 0, follow, attack, release, pixelLimit, opaque = false } = motion;
  const view = {
    time: initialTime,
    x: 0.5,
    y: 0.5,
    pressure: 0,
    echo: 0,
    trail: 1,
    width: 0,
    height: 0,
    compact: false,
    approach: 0,
    origin: 0.5,
  };
  const canvas = one('canvas', node);
  const ctx = canvas.getContext('2d', { alpha: !opaque });
  if (!ctx) return () => {};
  let frame = 0,
    last = 0,
    seen = false,
    down,
    ax = 0.5,
    ay = 0.5,
    hover = false,
    pulse = 0,
    at = 0,
    samples = 0,
    slow = 0;
  let measured = false;
  let covered = !!one('dialog[open]');
  const ready = () => seen && !document.hidden && !covered;
  function request() {
    if (!frame && ready()) frame = requestAnimationFrame(tick);
  }
  function size() {
    view.width = node.clientWidth;
    view.height = node.clientHeight;
    if (!view.width || !view.height) return false;
    const limit = view.compact ? pixelLimit * 0.62 : pixelLimit;
    const scale = Math.min(
      view.compact ? 1.35 : 2.1,
      devicePixelRatio || 1,
      Math.sqrt(limit / (view.width * view.height))
    );
    const width = Math.max(1, Math.round(view.width * scale)),
      height = Math.max(1, Math.round(view.height * scale));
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
    // Each callback is already synchronized to the display. A fixed interval
    // drops alternate frames on high-refresh screens.
    const dt = last ? Math.min(0.15, Math.max(0, (now - last) / 1000)) : 0;
    last = now;
    const freeze = reduce.matches;
    const held = down !== undefined;
    const lean = freeze ? 1 : 1 - Math.exp(-dt * follow);
    view.x += (ax - view.x) * lean;
    view.y += (ay - view.y) * lean;
    view.approach += (Number((!freeze && hover) || held) - view.approach) * lean;
    view.pressure +=
      (Number(held) - view.pressure) * (freeze ? 1 : 1 - Math.exp(-dt * (held ? attack : release)));
    if (freeze) {
      view.time = initialTime;
      view.trail = 1;
      view.echo = 0;
    } else motion.advance(view, dt, pulse);
    const before = performance.now();
    if (!opaque) ctx.clearRect(0, 0, view.width, view.height);
    draw(ctx, view, now, freeze);
    if (freeze) return;
    // Keep velocity and interactivity under load. Reduce geometry and
    // pixel count only after sustained pressure, never on a single late frame.
    if (!view.compact && dt > 0) {
      if (dt > 0.023 || performance.now() - before > 8) slow++;
      if (++samples === 30) {
        if (slow >= 9) {
          view.compact = true;
          measured = false;
        }
        samples = slow = 0;
      }
    }
    request();
  }
  function aim(e) {
    if (down !== undefined && down !== e.pointerId) return;
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return;
    ax = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    ay = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
    hover = e.pointerType === 'mouse';
    if (reduce.matches && down !== undefined) request();
  }
  function press(id) {
    if (down !== undefined) return;
    down = id;
    at = performance.now();
    pulse = 0;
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
    if (e.pointerType === 'mouse' && e.cancelable) e.preventDefault();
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
      pulse = 0;
      view.approach = view.pressure = 0;
      ax = ay = 0.5;
      last = samples = slow = 0;
      hover = false;
      cancelAnimationFrame(frame);
      frame = 0;
    } else request();
  };
  window.addEventListener('blur', finish);
  document.addEventListener('visibilitychange', reset);
  document.addEventListener('layer-change', () => {
    covered = !!one('dialog[open]');
    reset();
  });
  const relabel = () => node.setAttribute('aria-label', say(...label));
  relabel();
  document.addEventListener('site-language', relabel);
  new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1].isIntersecting;
    reset();
  }).observe(node);
  const resize = () => {
    measured = false;
    view.compact = false;
    last = samples = slow = 0;
    request();
  };
  new ResizeObserver(resize).observe(node);
  window.addEventListener('resize', resize, { passive: true });
  reduce.addEventListener('change', () => {
    last = 0;
    view.trail = 1;
    pulse = 0;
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
// Bake the four light layers once per tint. Each moving highlight then
// needs a single rotated image, including while the pointer is held.
const sparks = new Map();
function flash(c, x, y, amp, kind, tilt = 0) {
  if (amp < 0.01) return;
  let sprite = sparks.get(kind);
  if (!sprite) {
    sprite = document.createElement('canvas');
    sprite.width = 264;
    sprite.height = 172;
    const g = sprite.getContext('2d');
    g.scale(2, 2);
    g.globalCompositeOperation = 'lighter';
    shine(g, kind, 66, 43, 66, 43, 0.62);
    shine(g, 'white', 66, 43, 22, 12, 0.91);
    shine(g, 'white', 66, 43, 5.4, 4.7, 1);
    shine(g, 'white', 66, 43, 44, 2.4, 0.7);
    sparks.set(kind, sprite);
  }
  c.save();
  c.translate(x, y);
  c.rotate(tilt);
  c.scale(amp, amp);
  c.globalAlpha = 1;
  c.drawImage(sprite, -66, -43, 132, 86);
  c.restore();
}
function movingCrest(v, u) {
  const dx = Math.abs(u - v.origin);
  return v.echo * bell((dx - v.trail * 0.93) * 18);
}
// Resolve the shared harmonics per horizontal sample. Each thread is a
// weighted sum of those four values and stays attached to the same endpoints.
function ribbon() {
  const flecks = atoms(230).map(([origin, b, c, z], i) => ({
    origin,
    velocity: (0.034 + 0.055 * b) * (i % 2 ? 1 : -1),
    size: 0.5 + 1.15 * c ** 4,
    offset: (2 * b - 1) * (0.87 + z * 0.55),
    light: 0.21 + 0.38 * z,
  }));
  let width, height, compact, end, length, steps, d, fill, columns, count;
  function geometry(ctx, w, h, small) {
    width = w;
    height = h;
    compact = small;
    const narrow = w < 650;
    end = one('.signal-node.left').offsetWidth * 0.5 + 2;
    length = w - 2 * end;
    const spacing = (narrow ? 4.6 : 8.8) * (compact ? 1.32 : 1);
    steps = Math.max(60, Math.min(186, Math.ceil(length / spacing)));
    d = length / steps;
    count = compact ? (narrow ? 20 : 30) : narrow ? 28 : 43;
    columns = Array.from({ length: steps + 1 }, (_, j) => {
      const u = j / steps;
      const envelope = Math.sin(Math.PI * u) ** 0.73;
      return {
        x: end + u * length,
        u,
        envelope,
        arc: envelope ** 4,
        neck: bell(10 * (u - 0.5)),
        y: 0,
        amp: 0,
        a: 0,
        b: 0,
        c: 0,
        k: 0,
      };
    });
    fill = illumination(ctx, w, h, waveHues);
  }
  const shapeAt = (a, b, c, k, q) => q.y + q.a * a + q.b * b + q.c * c + q.k * k;
  return (ctx, v, relay) => {
    const { width: w, height: h, time: t, pressure: p, approach: m, x, y } = v;
    if (w !== width || h !== height || v.compact !== compact) geometry(ctx, w, h, v.compact);
    if (length <= 0) return;
    const narrow = w < 650;
    const peak = Math.min(h * 0.42, length * 0.36);
    const focus = waveClamp((x * w - end) / length),
      brightness = 1 + 0.6 * p;
    const offset = -h * 0.16 * relay;
    for (let j = 0; j <= steps; j++) {
      const q = columns[j],
        u = q.u;
      const touch = m > 0.001 || p > 0.001 ? bell((u - focus) * 6.7) : 0;
      const flow = fullTurn * u - t * 0.84;
      const path = 1.13 * Math.sin(flow * 0.88 + t * 0.38);
      const theta =
        fullTurn * u * 1.55 + path + t * 0.63 + 0.52 * Math.sin(10.2 * u - t * 0.64) + 0.52 * p * touch;
      const breadth = 0.67 + 0.16 * Math.cos(17 * u - t * 0.78) + 0.09 * Math.sin(u * 9 + t * 0.58);
      const spread = q.envelope * (1 - relay * q.neck) * peak;
      const crest = v.echo > 0.001 ? movingCrest(v, u) : 0;
      q.y = h * 0.5 + offset * q.arc + spread * (0.134 * Math.sin(flow * 1.6) + touch * m * (y - 0.5) * 0.51);
      const amp = spread * breadth * (1 - 0.78 * p * touch + 0.13 * crest);
      q.amp = amp;
      const bend = 2.5 * theta - t * 0.35;
      q.a = amp * 0.8 * Math.sin(theta);
      q.b = amp * (0.8 * Math.cos(theta) + 0.114 * Math.sin(bend));
      q.c = amp * (0.133 * Math.sin(2.6 * theta + t * 0.28) + 0.114 * Math.cos(bend));
      q.k = amp * 0.165 * Math.cos(u * 11.4 + t * 0.81);
    }
    ctx.globalCompositeOperation = 'lighter';
    const center = columns[Math.floor(steps / 2)].y;
    shine(ctx, 'blue', w * 0.32, h * 0.49, length * 0.43, h * 0.61, 0.19);
    shine(ctx, 'violet', w * 0.72, h * 0.52, length * 0.42, h * 0.58, 0.15);
    shine(ctx, 'white', w / 2, center, 190, 108, 0.14 * relay);
    ctx.strokeStyle = fill;
    const density = Math.sqrt((narrow ? 34 : 51) / count);
    const phaseAt = (n) => n * fullTurn + 0.3 * Math.sin(n * fullTurn * 2 - t * 0.32) + t * 0.29;

    function strand(n, alpha, weight, phaseOffset = 0) {
      const theta = phaseAt(n) + phaseOffset;
      const a = Math.cos(theta),
        b = Math.sin(theta),
        c = Math.sin(theta * 3.1),
        k = 2 * n - 1;
      ctx.beginPath();
      for (let j = 0; j <= steps; j++) {
        const q = columns[j];
        ctx.lineTo(q.x, shapeAt(a, b, c, k, q));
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
      strand(n, density * (0.125 + 0.245 * light ** 3), narrow ? 0.88 : 0.95);
    }
    for (let j = 0; j < 4; j++) {
      const phase = t * 0.42 + j * 1.51;
      strand(0.09 + j * 0.245, 0.072, 3, phase);
      strand(0.09 + j * 0.245, 0.46, 1.05, phase);
    }
    ctx.fillStyle = '#bad8ff';
    const dustCount = compact ? (narrow ? 58 : 142) : narrow ? 98 : 230;
    for (let i = 0; i < dustCount; i++) {
      const dot = flecks[i],
        distance = dot.origin + t * dot.velocity;
      const u = distance - Math.floor(distance);
      const slot = u * steps,
        j = Math.min(steps - 1, Math.floor(slot)),
        mix = slot - j;
      const q = columns[j],
        next = columns[j + 1];
      ctx.globalAlpha = 0.09 + dot.light * Math.sin(Math.PI * u);
      ctx.fillRect(
        end + u * length,
        waveMix(q.y, next.y, mix) + waveMix(q.amp, next.amp, mix) * dot.offset,
        dot.size,
        dot.size
      );
    }
    for (let i = 0; i < 5; i++) {
      const sign = i % 2 ? 1 : -1;
      const distance = i * 0.217 + sign * t * (0.18 + i * 0.016);
      const u = distance - Math.floor(distance);
      const index = u * steps,
        j = Math.min(steps - 1, Math.floor(index)),
        q = columns[j];
      const a = phaseAt((i + 0.4) / 5);
      const ca = Math.cos(a),
        sa = Math.sin(a),
        third = Math.sin(3.1 * a);
      const pos = (col) => shapeAt(ca, sa, third, (2 * (i + 0.4)) / 5 - 1, col);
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
        fy = waveMix(columns[j].y, columns[j + 1].y, k - j);
      shine(ctx, 'blue', fx, fy, 80 + 126 * p, 64 + 80 * p, 0.19 * m + 0.56 * p + 0.31 * v.echo);
      if (p > 0.008) flash(ctx, fx, fy, p * 1.25, 'blue');
      if (v.echo > 0.03)
        for (const sign of [-1, 1]) {
          const u = v.origin + sign * 0.93 * v.trail;
          if (u > 0 && u < 1)
            flash(ctx, end + u * length, columns[Math.round(u * steps)].y, v.echo * 1.7, 'blue');
        }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };
}

// The two layers share the same blue-to-rose dye. Only their folds move.
function veil() {
  const { sin, cos, PI } = Math;
  let width, height, compact, columns, threads, dye;

  function layout(ctx, w, h, light) {
    width = w;
    height = h;
    compact = light;
    const narrow = w < 600;
    // At least 51 intervals keep the final half-step inside the 1% bleed.
    const steps = light ? (narrow ? 52 : 60) : narrow ? 54 : 82;
    const count = light ? (narrow ? 24 : 42) : narrow ? 34 : 62;
    const density = (narrow ? 40 : 74) / (count + 1);
    const frequency = narrow ? 6.2 : 10.6;
    dye = illumination(ctx, w, 0, ['#392a65', '#8caafe', '#fce0ff', '#dd77ac', '#ffb8ad']);
    columns = Array.from({ length: steps + 1 }, (_, i) => {
      const u = i / steps;
      const x = Math.fround((w * i) / steps);
      return {
        u,
        x,
        center: (Math.fround((w * (i - 1)) / steps) + x) * 0.5,
        phase: u * frequency,
        slope: 0.19 * (u - 0.5) ** 2,
        middle: 0,
        span: 0,
        sine: 0,
        cosine: 0,
      };
    });
    threads = Array.from({ length: count + 1 }, (_, j) => {
      const n = j / count;
      return {
        bend: sin(PI * (n - 0.5)),
        tangent: cos(PI * (n - 0.5)),
        sine: sin(n * 7),
        cosine: cos(n * 7),
        phase: n * 13,
        alpha: 0.045 + 0.083 * (2 * n - 1) ** 4,
        density,
        soft: j % 6 === 0,
        edge: j === 0 || j === count,
      };
    });
  }

  function paint(ctx, view) {
    const { width: w, height: h, time: t, pressure, approach, x, y, echo, trail, origin } = view;
    if (w !== width || h !== height || compact !== view.compact) layout(ctx, w, h, view.compact);
    ctx.fillStyle = '#09090e';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = dye;
    const weight = pressure + 0.17 * approach;

    for (let layer = 1; layer >= 0; layer--) {
      const tt = t * (0.72 + 0.122 * layer);
      const flow = tt * 0.84 + layer * 3.34;
      // Resolve the bend and touch response once per column, then reuse
      // both for all the threads passing through it.
      for (const q of columns) {
        const u = q.u;
        const grip = weight ? weight * bell((u - x) * 4.6) : 0;
        const ripple = echo ? echo * bell((Math.abs(u - origin) - 0.59 * trail) * 18) : 0;
        const phase = 5.59 * u - tt * 0.71 + layer * 1.75 + 0.39 * sin(tt + u * 4.7);
        const curl = cos(u * 6 + 1.24 * sin(4.44 * u + tt * 0.4) + flow + grip * 1.78);
        q.middle = Math.fround(
          h *
            (0.54 +
              0.115 * sin(phase) +
              0.062 * sin(9.81 * u + 0.86 * tt + 1.52 * layer) +
              0.034 * cos(14.4 * u - tt * 1.13 + 2.13 * layer) +
              q.slope +
              0.043 * layer +
              0.31 * (y - 0.5) * grip -
              0.07 * ripple)
        );
        q.span = Math.fround(
          h * (0.024 + 0.134 * Math.sqrt(0.04 + curl * curl)) * (1 + 0.26 * layer + 0.18 * grip)
        );
        const twist = 0.0155 * PI * Math.fround(curl);
        q.sine = twist * sin(t + q.phase);
        q.cosine = twist * cos(t + q.phase);
      }

      const brightness = (1 - 0.41 * layer) * 1.22;
      const lightPhase = t * 0.88 + layer * 2.15;
      for (const thread of threads) {
        const { bend, tangent, sine, cosine } = thread;
        ctx.beginPath();
        let last = 0;
        for (let i = 0; i < columns.length; i++) {
          const q = columns[i];
          // Twist stays below 0.07 radians. Expand around the cached thread angle.
          const twist = q.sine * cosine + q.cosine * sine;
          const offset = bend + twist * (tangent - 0.5 * twist * bend);
          const py = Math.fround(q.middle + q.span * offset);
          if (i === 0) ctx.moveTo(0, py);
          else ctx.quadraticCurveTo(columns[i - 1].x, last, q.center, (last + py) * 0.5);
          last = py;
        }
        const glint = 0.5 + 0.5 * cos(thread.phase + lightPhase);
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = brightness * thread.density * (thread.alpha + 0.149 * glint ** 6);
        ctx.stroke();
        if (thread.soft) {
          ctx.lineWidth = h * 0.052;
          ctx.globalAlpha = 0.044 * thread.density;
          ctx.stroke();
        }
        if (thread.edge) {
          ctx.lineWidth = 0.83;
          ctx.globalAlpha = 0.44;
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  kineticSurface(
    one('.sunrise'),
    paint,
    ['Hold and drag to twist the ribbons', 'Нажмите и потяните, чтобы закрутить ленты'],
    {
      initialTime: 2,
      follow: 23,
      attack: 13,
      release: 7,
      opaque: true,
      pixelLimit: 1100000,
      advance(view, dt, pulse) {
        view.time += dt * (1.8 + 0.6 * view.pressure);
        view.trail = Math.min(2, view.trail + dt);
        view.echo = pulse * Math.exp(-view.trail * 1.85) * waveClamp(2 - view.trail * 1.2);
      },
    }
  );
}
veil();
