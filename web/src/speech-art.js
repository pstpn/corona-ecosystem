'use strict';

// The two short examples share this envelope with the cover. No microphone,
// audio graph or timer is needed to follow the recording.
function speechArt(canvas, sample) {
  const levels =
    lang === 'ru'
      ? [
          0, 5, 5, 2, 0, 4, 65, 64, 100, 78, 13, 4, 70, 66, 46, 9, 7, 15, 87, 31, 10, 5, 5, 17, 69, 72, 69,
          41, 33, 19, 4, 0,
        ]
      : [0, 38, 85, 67, 47, 77, 100, 90, 60, 9, 4, 8, 11, 66, 52, 22, 62, 52, 31, 4, 0];
  const ctx = canvas.getContext('2d');
  if (!ctx) return { pause: () => {}, destroy: () => {} };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const landscape = matchMedia('(orientation:landscape) and (max-height:540px)');
  const { sin, cos, PI } = Math;
  const ribs = Array.from({ length: 82 }, (_, index) => {
    const u = index / 81;
    const shape = sin(PI * u);
    return {
      u,
      shape,
      t: 2 * PI * u,
      span: 0.33 + 0.71 * Math.pow(shape, 0.84),
      taper: 1 - 0.97 * Math.max(0, (u - 0.71) / 0.29) ** 2,
    };
  });
  const gradient = (x, stops) => {
    const paint = ctx.createLinearGradient(x, -1, 1, 1);
    for (const [at, color] of stops) paint.addColorStop(at, color);
    return paint;
  };
  const amber = gradient(-1, [
    [0, '#fff2c4'],
    [0.07, '#ffbf65'],
    [0.34, '#ff7b13'],
    [0.58, '#f14900'],
    [0.83, '#b82b00'],
    [0.96, '#fc5a06'],
    [1, '#ffb34e'],
  ]);
  const gleam = gradient(-0.6, [
    [0, '#ffffdf'],
    [0.15, '#ffde87'],
    [0.46, '#ff9b46'],
    [0.76, '#ffc079'],
    [1, '#ffb54f'],
  ]);
  let width = 0,
    height = 0,
    frame = 0,
    last = 0,
    elapsed = 0,
    energy = 0,
    paused = false,
    visible = false;
  function paint(time, entry) {
    const w = width,
      h = height,
      side = landscape.matches;
    const radius = Math.min(0.335 * w, 0.355 * h);
    const midX = (side ? 0.419 : 0.51) * w;
    const sway = 0.13 * sin(time * 0.8),
      variation = 0.6 * cos(time * 0.55);
    ctx.clearRect(0, 0, w, h);
    for (const { u, shape, t, span, taper } of ribs) {
      const tilt = -0.42 + 0.69 * cos(1.47 * t + time * 0.48) + sway;
      const envelope = (span + 0.13 * sin(t * 2.7 + time * 1.14)) * (side ? taper : 1);
      const length = radius * envelope * (0.8 + 0.21 * entry) * (1 + energy * 0.14 * cos(t * 2 + time * 6.8));
      const x = midX + (u - 0.5) * w * (side ? 1.035 : 1.19);
      const breadth = (0.13 + 0.28 * (0.5 + 0.5 * sin(t * 1.5 + time * 0.47 + 1.6))) * length;
      const bend =
        radius * (0.27 * sin(1.25 * t + variation) + 0.045 * cos(2 * t - time * 0.3) - 0.65 * (u - 0.5));
      const turn = tilt + 0.55 * (1 - entry);
      const room = Math.max(2, h * 0.468 - Math.hypot(length * cos(turn), breadth * sin(turn)));
      const y = h * 0.5 + room * Math.tanh(bend / room);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      // Paint in a normalized space to reuse two gradients for the entire
      // surface. Draw highlights in screen units to keep hairlines sharp.
      ctx.save();
      ctx.scale(breadth, length);
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, 2 * PI);
      ctx.fillStyle = amber;
      ctx.globalAlpha = 0.38 + 0.21 * shape;
      ctx.fill();
      ctx.strokeStyle = gleam;
      ctx.globalAlpha = 0.65 + 0.35 * sin(t + time * 0.68) ** 2;
      ctx.lineWidth = (0.65 + 1.38 * (0.5 + 0.5 * cos(t * 1.9 + time * 0.79))) / Math.sqrt(breadth * length);
      ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.ellipse(0, 0, breadth * 0.96, length * 0.982, 0, PI * 0.12, PI * 0.93);
      ctx.lineWidth = 0.62;
      ctx.strokeStyle = '#872300';
      ctx.globalAlpha = 0.29;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, breadth * 0.98, length * 0.994, 0, PI * 1.28, PI * 1.72);
      ctx.lineWidth = 1.32;
      ctx.strokeStyle = '#fff9d1';
      ctx.globalAlpha = 0.4 + 0.53 * sin(t * 1.27 - time) ** 6;
      ctx.stroke();
      ctx.restore();
    }
  }
  function draw(now) {
    if (!last || now - last >= 14) {
      const seconds = last ? Math.min(0.045, (now - last) / 1000) : 0;
      last = now;
      elapsed += seconds;
      const level = sample.paused ? 0 : (levels[Math.floor(sample.currentTime * 25)] || 0) / 100;
      energy += (level - energy) * (1 - Math.exp(-seconds * 15));
      paint(elapsed, 1 - Math.pow(1 - Math.min(elapsed / 0.68, 1), 3));
    }
    frame = requestAnimationFrame(draw);
  }
  function update() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    if (document.hidden || paused || !visible || !width || !height) return;
    if (reduced.matches) paint(1.6, 1);
    else frame = requestAnimationFrame(draw);
  }
  const sizing = new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    height = entry.contentRect.height;
    const scale = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(645000 / Math.max(1, width * height)));
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    update();
  });
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  sizing.observe(canvas);
  visibility.observe(canvas);
  reduced.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  return {
    pause(value) {
      paused = value;
      update();
    },
    destroy() {
      paused = true;
      cancelAnimationFrame(frame);
      sizing.disconnect();
      visibility.disconnect();
      reduced.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
    },
  };
}
