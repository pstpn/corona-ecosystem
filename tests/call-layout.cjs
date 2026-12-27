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
      if (i === 0 || i === 100) {
        const target = i ? items[index].to : items[index].from;
        for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(box[k] - target[k]) < 0.001);
      }
      for (const other of seats.slice(index + 1)) {
        // Only the two folded seats may exchange positions while fully
        // transparent. Even one visible pixel must stay in its own cell.
        if (box.opacity === 0 || other.opacity === 0) continue;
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
      const shown = faces.filter((box) => box.opacity !== 0);
      assert(shown.length >= 4);
      assert(shown.every((b) => b.y - b.h / 2 >= view.y + view.h / 2 - 0.01));
      assert(Math.abs(faces[0].y - faces[1].y) < 0.01, 'top row aligned');
      assert(Math.abs(faces[4].y - faces[5].y) < 0.01, 'bottom row aligned');
    }
    check(items);
  }
});
