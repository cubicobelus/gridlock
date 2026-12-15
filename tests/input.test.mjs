// Road drawing through the real input code, driven by fake pointer events.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sim from '../src/sim/game.js';
import { createInput } from '../src/input/input.js';
import { blankMap, road } from './_util.mjs';

const TILE = 32;

// A canvas stand-in that keeps the handlers, and a camera with world = screen.
function setup() {
  const g = sim.createGame(blankMap(20, 14, {
    start: { house: { x: 3, y: 6, door: [1, 0] }, work: { x: 13, y: 6, door: [-1, 0] } },
  }), 1, { noOver: true, noSpawn: true });
  const on = {}, tips = [];
  const canvas = {
    style: {}, addEventListener: (type, fn) => { on[type] = fn; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}, releasePointerCapture() {},
  };
  const cam = {
    toWorld: (sx, sy) => [sx, sy], tileAt: (sx, sy) => [Math.floor(sx / TILE), Math.floor(sy / TILE)], pan() {},
  };
  const hooks = { gesture() {}, active: () => true, build() {}, tip: t => { if (t) tips.push(t); }, changed() {} };
  const input = createInput({ canvas, cam, sim, getGame: () => g, hooks });
  // drag through tile points (fractions allowed), 8 moves per leg (1 = a jump)
  const drag = (pts, steps = 8) => {
    const at = ([x, y]) => ({ clientX: (x + 0.5) * TILE, clientY: (y + 0.5) * TILE });
    const ev = p => ({ pointerId: 1, pointerType: 'mouse', button: 0, preventDefault() {}, ...at(p) });
    on.pointerdown(ev(pts[0]));
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      for (let s = 1; s <= steps; s++) on.pointermove(ev([a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps]));
    }
    on.pointerup(ev(pts[pts.length - 1]));
  };
  return { g, input, drag, tips };
}
const joined = (g, p, q) => g.links.some(l =>
  (l.a[0] === p[0] && l.a[1] === p[1] && l.b[0] === q[0] && l.b[1] === q[1]) ||
  (l.a[0] === q[0] && l.a[1] === q[1] && l.b[0] === p[0] && l.b[1] === p[1]));

test('a drag that starts on a house lays road from its door', () => {
  const { g, drag } = setup();          // house (3,6), door tile (4,6)
  drag([[3, 6], [8, 6]]);
  assert.ok(joined(g, [4, 6], [5, 6]), 'road leaves the door tile');
  assert.ok(joined(g, [7, 6], [8, 6]), 'and runs to the cursor');
});

test('a drag pressed at the far edge of a house still leaves by the door', () => {
  const { g, drag } = setup();
  drag([[2.55, 6], [8, 6]]);             // pressed near the house's west edge, door is east
  assert.ok(joined(g, [4, 6], [5, 6]), 'road leaves the door tile');
  assert.ok(!g.links.some(l => l.a[0] < 4 || l.b[0] < 4), 'no road wraps round the house');
});

test('a drag that starts on a workplace lays road from its door', () => {
  const { g, drag } = setup();          // workplace (13..14, 6..7), door tile (12,6)
  drag([[14, 7], [9, 6]]);
  assert.ok(joined(g, [12, 6], [11, 6]), 'road leaves the door tile');
});

test('a drag from a house to a road just past its door joins them', () => {
  const { g, drag } = setup();
  road(g, [[5, 6], [6, 7], [7, 8]]);    // a diagonal road ending one tile past the door
  const links = g.links.length;
  drag([[3, 6], [5, 6]]);               // release right on the road's end
  assert.ok(joined(g, [4, 6], [5, 6]), 'door tile joined to the road');
  assert.equal(g.links.length, links + 1);
});

test('a drag into the next tile lays one link, and undo takes it back', () => {
  const { g, drag, input } = setup();
  drag([[6, 3], [7, 3]]);
  assert.ok(joined(g, [6, 3], [7, 3]));
  assert.ok(input.undo());
  assert.equal(g.links.length, 0);
});

test('a click on a house lays nothing and shows no tip', () => {
  const { g, drag, tips } = setup();
  drag([[3, 6], [3, 6]]);
  assert.equal(g.links.length, 0);
  assert.deepEqual(tips, []);
});

const touches = (g, t) => g.links.some(l => (l.a[0] === t[0] && l.a[1] === t[1]) || (l.b[0] === t[0] && l.b[1] === t[1]));

test('letting go finishes the road to the tile under the cursor', () => {
  // a quick flick: one move, released in the near half of a tile (used to stop a tile short)
  let { g, drag } = setup();
  drag([[3, 6], [4, 7.6]], 1);           // cursor in tile (4,8), 0.6 tiles past the centre of (4,7)
  assert.ok(touches(g, [4, 8]), 'flick reaches the release tile');
  // a drag that locks onto the diagonal, then ends 0.7 tiles off it (the lock neither stepped nor let go)
  ({ g, drag } = setup());
  drag([[3, 6], [5, 8]], 2);
  assert.ok(touches(g, [5, 8]), 'drifting off a locked line still reaches the release tile');
  // release points all round the house: the road always reaches the tile under the cursor
  let miss = 0;
  for (let x = 4; x <= 10; x += 0.5) for (let y = 7; y <= 12; y += 0.5) for (const steps of [1, 8]) {
    ({ g, drag } = setup());
    drag([[3, 6], [x, y]], steps);
    if (!touches(g, [Math.floor(x + 0.5), Math.floor(y + 0.5)])) miss++;
  }
  assert.equal(miss, 0);
});

test('a slow diagonal drag pressed near a tile corner starts on its line (not one tile off)', () => {
  // pressed at the bottom-left of tile (6,3) and dragged slowly down-right: the first
  // step used to go straight down, and the whole road ran one tile off with a kink
  for (const [ox, oy, dx, dy] of [[-.35, .35, 1, 1], [.35, -.35, 1, 1], [-.35, -.35, -1, 1], [.35, .35, 1, -1]]) {
    const { g, drag } = setup();
    const s = [6 + (dx < 0 ? 4 : 0), 3 + (dy < 0 ? 4 : 0)];
    drag([[s[0] + ox, s[1] + oy], [s[0] + 4 * dx + ox, s[1] + 4 * dy + oy]], 60);
    assert.equal(g.links.length, 4, JSON.stringify(g.links.map(l => [l.a, l.b])));
    for (let i = 0; i < 4; i++) assert.ok(joined(g, [s[0] + i * dx, s[1] + i * dy], [s[0] + (i + 1) * dx, s[1] + (i + 1) * dy]), 'step ' + i);
  }
});
