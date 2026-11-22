import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, act, serialize, load, STEP_MS } from '../src/sim/game.js';
import * as T from '../src/tuning.js';
import { loadMap } from './_util.mjs';

// Lay a straight road from the first house's door to the first workplace's door
// using the same shortest-path idea as a player: walk tile by tile.
function connectStart(game) {
  const h = game.houses[0], w = game.works[0];
  const a = [h.x + h.door[0], h.y + h.door[1]];
  const wd = w.door;
  const b = wd[1] === -1 ? [w.x, w.y - 1] : wd[1] === 1 ? [w.x, w.y + 2] : wd[0] === -1 ? [w.x - 1, w.y] : [w.x + 2, w.y];
  let [x, y] = a;
  while (x !== b[0] || y !== b[1]) {
    const nx = x + Math.sign(b[0] - x), ny = y + Math.sign(b[1] - y);
    const r = act(game, { type: 'road', from: [x, y], to: [nx, ny] });
    assert.ok(r.ok || r.reason === 'Already a road', 'road ' + r.reason);
    x = nx; y = ny;
  }
}

function runDays(game, days) {
  const target = days * T.STEPS_PER_DAY;
  while (game.time.step < target && !game.over) {
    if (game.offer) act(game, { type: 'pick', index: 0 });
    step(game);
  }
}

test('STEP_MS is 50', () => assert.equal(STEP_MS, 50));

test('same seed gives an identical run', () => {
  const a = createGame(loadMap('plain'), 7, { noOver: true });
  const b = createGame(loadMap('plain'), 7, { noOver: true });
  connectStart(a); connectStart(b);
  runDays(a, 6); runDays(b, 6);
  assert.equal(serialize(a), serialize(b));
});

test('save at day 3, load, continue to day 6 matches an uninterrupted run', () => {
  const a = createGame(loadMap('plain'), 11, { noOver: true });
  connectStart(a);
  runDays(a, 3);
  const b = load(serialize(a));
  runDays(a, 6);
  runDays(b, 6);
  assert.equal(serialize(b), serialize(a));
});

test('clock waits for the first road', () => {
  const g = createGame(loadMap('plain'), 1);
  for (let i = 0; i < 100; i++) step(g);
  assert.equal(g.time.step, 0);
  assert.equal(g.started, false);
  connectStart(g);
  assert.equal(g.started, true);
  step(g);
  assert.equal(g.time.step, 1);
});

test('spawner adds buildings over the first days, all on land with a usable door tile', () => {
  const g = createGame(loadMap('river'), 3, { noOver: true });
  connectStart(g);
  runDays(g, 10);
  const n = g.houses.length + g.works.length;
  assert.ok(n >= 8, 'expected at least 8 buildings by day 10, got ' + n);
  const land = (x, y) => x >= 0 && y >= 0 && x < g.map.w && y < g.map.h && '.p'.includes(g.map.terrain[y][x]);
  for (const h of g.houses) {
    assert.ok(land(h.x, h.y), 'house on land');
    assert.ok(land(h.x + h.door[0], h.y + h.door[1]), 'house door on land');
  }
  for (const w of g.works) {
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) assert.ok(land(w.x + dx, w.y + dy), 'work on land');
  }
});

test('new colours arrive in order', () => {
  const g = createGame(loadMap('plain'), 5, { noOver: true });
  connectStart(g);
  runDays(g, 15);
  assert.deepEqual(g.colours.slice(0, 2), ['amber', 'cyan']);
});
