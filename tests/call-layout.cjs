// Between a roster update and the final grid the remaining seats must
// never cover each other. Exercise both directions and incomplete rows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const room = vm.createContext({});
vm.runInContext(fs.readFileSync('web/src/call-layout.js', 'utf8'), room);
test('all four turns fit wide slides and tall phone captures into the visible window', () => {
  for (const [w, h] of [
    [1280, 720],
    [720, 1280],
    [1024, 768],
    [640, 640],
  ]) {
    for (const [width, height] of [
      [300, 143],
      [280, 500],
      [284, 119],
      [824, 316],
      [1097, 592],
    ]) {
      for (let angle = -180; angle <= 180; angle++) {
        const { across, down, scale } = room.coronaTurnFit(w, h, angle, width, height);
        const x = (across * scale) / width,
          y = (down * scale) / height;
        assert(x > 0 && y > 0);
        assert(Math.abs(Math.max(x, y) - 1) < 1e-8);
        if (angle % 90 === 0) {
          assert(Math.abs(across - (angle % 180 ? h : w)) < 1e-8);
          assert(Math.abs(down - (angle % 180 ? w : h)) < 1e-8);
        }
      }
    }
  }
});
function tiles(columns, total, width, height, bottom = 0) {
  const gap = 8,
    rows = Math.ceil(total / columns);
  const w = (width - gap * (columns - 1)) / columns;
  const h = (height - gap * (rows - 1)) / rows;
  return Array.from({ length: total }, (_, i) => ({
    x: w / 2 + (i % columns) * (w + gap),
    y: bottom + h / 2 + Math.floor(i / columns) * (h + gap),
    w,
    h,
  }));
}
function check(items) {
  const interpolate = room.coronaGridPath(items);
  for (let i = 0; i <= 100; i++) {
    const seats = items.map((_, index) => interpolate(index, i / 100));
    for (const [index, box] of seats.entries()) {
      assert.ok(box.w > 0 && box.h > 0);
      assert.equal(box.opacity ?? 1, 1, 'retained seats stay visible');
      if (i === 0 || i === 100) {
        const target = i ? items[index].to : items[index].from;
        for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(box[k] - target[k]) < 0.001);
      }
      for (const other of seats.slice(index + 1)) {
        const dx = Math.abs(box.x - other.x) - (box.w + other.w) / 2;
        const dy = Math.abs(box.y - other.y) - (box.h + other.h) / 2;
        assert.ok(Math.max(dx, dy) > -0.01, 'overlapping seats at ' + i + '%');
      }
    }
  }
}
test('moving participants between the grid and the presentation strip preserves every boundary', () => {
  for (const [w, h] of [
    [320, 510],
    [361, 685],
    [800, 270],
    [1240, 720],
  ]) {
    for (let n = 3; n <= 6; n++) {
      const rows = tiles(w < h ? (n === 3 ? 1 : 2) : 3, n, w, h);
      const strip = tiles(w < h ? Math.min(n, 3) : n, n, w, Math.max(58, h * 0.28), h * 0.72);
      check(rows.map((from, i) => ({ from, to: strip[i] })));
      check(rows.map((to, i) => ({ from: strip[i], to })));
    }
  }
});
test('retained seats move without collisions when people leave the middle row', () => {
  for (let removed = 0; removed < 6; removed++) {
    const positions = tiles(2, 6, 361, 685);
    positions.splice(removed, 1);
    const five = tiles(2, 5, 361, 685);
    five[4] = { x: 180.5, y: five[4].y, w: 361, h: five[4].h };
    check(positions.map((from, i) => ({ from, to: five[i] })));
    check(positions.map((to, i) => ({ from: five[i], to })));
  }
});

test('the first screen and last screen preserve a clear seam above six seats', () => {
  const width = 361,
    height = 685;
  const seats = tiles(2, 6, width, height);
  const strip = tiles(3, 6, width, 208, height - 208);
  for (const reverse of [false, true]) {
    const slide = {
      from: { x: width / 2, y: -1, w: width, h: 1, screen: true },
      to: { x: width / 2, y: 234.5, w: width, h: 469, screen: true },
    };
    const moving = seats.map((from, i) => ({ from, to: strip[i] }));
    moving.unshift(slide);
    const items = reverse ? moving.map(({ from, to }) => ({ from: to, to: from })) : moving;
    const at = room.coronaGridPath(items);
    for (let i = 0; i <= 100; i++) {
      const p = i / 100;
      const view = at(0, p);
      const faces = items.slice(1).map((_, j) => at(j + 1, p));
      assert(faces.every((b) => b.y - b.h / 2 >= view.y + view.h / 2 - 0.01));
      assert(Math.abs(faces[0].y - faces[1].y) < 0.01, 'top row aligned');
      assert(Math.abs(faces[4].y - faces[5].y) < 0.01, 'bottom row aligned');
    }
    check(items);
  }
});

test('both crossing cameras keep their proportions and their place in the portrait grid', () => {
  for (const [w, h, stripHeight] of [
    [288, 400, 168],
    [320, 510, 212],
    [361, 685, 288],
    [361, 685, 208],
  ]) {
    const seats = tiles(2, 6, w, h);
    const strip = tiles(3, 6, w, stripHeight, h - stripHeight);
    const slide = {
      from: { x: w / 2, y: -1, w, h: 1, screen: true },
      to: { x: w / 2, y: (h - stripHeight - 8) / 2, w, h: h - stripHeight - 8, screen: true },
    };
    const items = [slide, ...seats.map((from, i) => ({ from, to: strip[i] }))];
    check(items);
    const at = room.coronaGridPath(items);
    for (let frame = 0; frame <= 100; frame++) {
      const positions = items.map((_, i) => at(i, frame / 100));
      const screen = positions[0];
      const page = room.coronaScreenReveal(screen, 1, screen.h / slide.to.h);
      const area = positions
        .slice(1)
        .reduce((sum, box) => sum + box.w * box.h, screen.w * screen.h * page.opacity);
      assert(area >= w * h * 0.77);
      for (const i of [3, 4]) {
        const { from, to } = items[i];
        const box = positions[i];
        const a = from.w / from.h,
          b = to.w / to.h;
        assert(box.w / box.h >= Math.min(a, b) - 0.001);
        assert(box.w / box.h <= Math.max(a, b) + 0.001);
        assert(Math.min(box.w, box.h) >= Math.min(to.w, to.h) * 0.55);
      }
    }
  }
});

test('six portrait seats align before the screen finishes opening', () => {
  for (const [w, h, strip] of [
    [288, 400, 168],
    [361, 685, 288],
    [361, 685, 208],
    [392, 732, 292],
  ]) {
    const grid = tiles(2, 6, w, h);
    [grid[2], grid[3]] = [grid[3], grid[2]];
    const compact = tiles(3, 6, w, strip, h - strip);
    const items = grid.map((from, i) => ({ from, to: compact[i] }));
    const path = room.coronaGridPath(items);
    const back = room.coronaGridPath(items.map(({ from, to }) => ({ from: to, to: from })));
    check(items);
    let previous = path(2, 0);
    for (let i = 1; i <= 100; i++) {
      const t = i / 100;
      const promoted = path(2, t);
      const other = path(1, t);
      assert(promoted.y >= previous.y - 0.1, 'the camera should not overshoot and bounce back');
      if (t <= 0.2) assert(Math.abs(promoted.x - other.x) < 0.01, 'move entire columns together on entry');
      if (t >= 0.85)
        assert(Math.abs(promoted.y - other.y) < 0.01, 'new row settles before final compression');
      for (let seat = 0; seat < 6; seat++) {
        const a = path(seat, t),
          b = back(seat, 1 - t);
        for (const key of ['x', 'y', 'w', 'h']) assert(Math.abs(a[key] - b[key]) < 0.01);
      }
      previous = promoted;
    }
  }
});

test('a second screen or an immediate reversal can interrupt the six-seat crossing', () => {
  const seats = tiles(2, 6, 361, 685);
  const one = tiles(3, 6, 361, 288, 397);
  const two = tiles(3, 6, 361, 192, 493);
  for (const [before, after] of [
    [seats, one],
    [one, seats],
  ]) {
    const at = room.coronaGridPath(before.map((from, i) => ({ from, to: after[i] })));
    for (const t of Array.from({ length: 99 }, (_, i) => (i + 1) / 100)) {
      for (const target of [seats, one, two]) {
        check(target.map((to, i) => ({ from: at(i, t), to })));
      }
    }
  }
});

test('portrait neighbours hold their side as the grid changes between two and three columns', () => {
  const width = 361,
    height = 685;
  const seats = (count, sharing) => {
    const h = sharing ? 212 : height;
    const columns = sharing && count !== 4 ? 3 : count === 3 ? 1 : 2;
    const layout = tiles(columns, count, width, h, height - h);
    if (columns === 2 && count >= 4) [layout[2], layout[3]] = [layout[3], layout[2]];
    if (count === 5 && !sharing) layout[4] = { ...layout[4], w: width, x: width / 2 };
    return layout;
  };
  for (const start of [false, true]) {
    const target = seats(6, !start);
    const items = seats(6, start).map((from, i) => ({ from, to: target[i] }));
    check(items);
    const path = room.coronaGridPath(items);
    for (let i = 0; i <= 100; i++) {
      const right = path(2, i / 100),
        left = path(3, i / 100);
      assert(right.x > width / 2 && left.x < width / 2);
      assert(Math.min(right.w, left.w) >= target[0].w * (start ? 0.63 : 1) - 0.01);
    }
    for (const n of [4, 5, 6])
      for (const finish of [false, true]) {
        const next = seats(n - 1, finish);
        for (let index = 0; index < n; index++) {
          const remaining = seats(n, start);
          remaining.splice(index, 1);
          check(remaining.map((from, i) => ({ from, to: next[i] })));
        }
      }
  }
});
test('an arriving screen fits its entire slot without cropping or stretching either axis', () => {
  for (const vertical of [true, false]) {
    let opacity = 0;
    for (let i = 0; i <= 40; i++) {
      const progress = i / 40;
      const x = vertical ? 1 : (1 + 360 * progress) / 361;
      const y = vertical ? (1 + 237 * progress) / 238 : 1;
      const box = { w: 361 * x, h: 238 * y };
      for (const ratio of [1, 1.3, 1.9, 8]) {
        const [sx, sy] = room.coronaScreenReveal(box, x, y, ratio).scale.split(' ').map(Number);
        assert(Math.abs(x * sx - y * sy) < 1e-8);
        assert(sx <= 1.00001 && sy <= Math.min(6, ratio) + 0.00001);
        assert(Math.abs(x * sx - Math.min(0.61 + 0.39 * Math.min(x, y), x, y * Math.min(6, ratio))) < 1e-8);
      }
      const page = room.coronaScreenReveal(box, x, y);
      assert(page.opacity >= opacity && page.opacity <= 1);
      if (progress <= 0.05) assert.equal(page.opacity, 0);
      if (progress >= 0.25) {
        assert.equal(page.opacity, 1);
      }
      if (progress === 1) assert.equal(page.scale, '1 1');
      opacity = page.opacity;
    }
  }
});
