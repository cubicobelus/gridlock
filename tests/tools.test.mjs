// One-way streets, priority signs and fast lanes (P-14, 2026-11-25).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, canAct, serialize, load } from '../src/sim/game.js';
import { RT, addBuilding, tkey } from '../src/sim/world.js';
import { trappedLinks } from '../src/sim/roads.js';
import { auditCars, mustStop } from '../src/sim/traffic.js';
import * as T from '../src/tuning.js';
import { blankMap, line, run } from './_util.mjs';

const INV = { road: 9999, oneway: 40, fast: 20, sign: 3, light: 2 };
const edge = (g, a, b) => RT(g).graph.edges.get(tkey(a[0], a[1]) + '>' + tkey(b[0], b[1])) || null;
const paint = (g, what, from, to, value = 1) => act(g, { type: 'paint', what, from, to, value });

// a ring road (4,4)-(12,4)-(12,10)-(4,10) with the start house and workplace on it
function ring(opts = {}) {
  const g = createGame(blankMap(26, 22, {
    start: { house: { x: 3, y: 6, door: [1, 0] }, work: { x: 13, y: 6, door: [-1, 0] } },
  }), 3, { noOver: true, noSpawn: true, flood: true, inventory: INV, ...opts });
  line(g, [4, 4], [12, 4]); line(g, [12, 4], [12, 10]); line(g, [12, 10], [4, 10]); line(g, [4, 10], [4, 4]);
  return g;
}

test('one-way: paint a link one way, turn it round for free, clear it for a refund', () => {
  const g = ring();
  assert.ok(paint(g, 'oneway', [5, 4], [6, 4]).ok);
  assert.equal(g.inventory.oneway, INV.oneway - 1);
  assert.ok(edge(g, [5, 4], [6, 4]) && !edge(g, [6, 4], [5, 4]), 'only the painted way is left');
  assert.equal(paint(g, 'oneway', [5, 4], [6, 4]).reason, 'Already one-way');
  assert.ok(paint(g, 'oneway', [6, 4], [5, 4]).ok, 'turn it round');
  assert.equal(g.inventory.oneway, INV.oneway - 1, 'turning round is free');
  assert.ok(edge(g, [6, 4], [5, 4]) && !edge(g, [5, 4], [6, 4]));
  assert.ok(paint(g, 'oneway', [6, 4], [5, 4], 0).ok, 'clear it');
  assert.equal(g.inventory.oneway, INV.oneway);
  assert.ok(edge(g, [6, 4], [5, 4]) && edge(g, [5, 4], [6, 4]));
  assert.equal(paint(g, 'oneway', [5, 4], [7, 4]).reason, 'Needs a road');
  g.inventory.oneway = 0;
  assert.equal(paint(g, 'oneway', [5, 4], [6, 4]).reason, 'No one-way tiles left');
});

test('one-way: never leaves cars without a way back', () => {
  const g = ring();
  line(g, [8, 10], [8, 15]); // a dead end off the ring
  assert.equal(canAct(g, { type: 'paint', what: 'oneway', from: [8, 14], to: [8, 15], value: 1 }).reason, 'Cars could not get back');
  // a whole side of the ring one way is fine: cars go round the other way
  for (let x = 4; x < 12; x++) assert.ok(paint(g, 'oneway', [x, 4], [x + 1, 4]).ok, 'top ' + x);
  // the opposite way on another side would make the ring a trap
  assert.equal(paint(g, 'oneway', [12, 6], [12, 5]).reason, 'Cars could not get back');
  assert.ok(paint(g, 'oneway', [12, 5], [12, 6]).ok, 'same way round is fine');
  assert.equal(trappedLinks(g).length, 0);
  // erasing a ring tile would strand the one-ways: they turn two-way again, refunded
  const before = g.inventory.oneway;
  assert.ok(act(g, { type: 'erase', tile: [4, 7] }).ok);
  assert.equal(trappedLinks(g).length, 0);
  const left = g.links.filter((l) => l.ow).length;
  assert.equal(left, 0, 'no one-way is left on a road with no loop');
  assert.equal(g.inventory.oneway, before + 9);
});

test('one-way ring: cars drive it without overlaps and still get to work', () => {
  const g = ring();
  addBuilding(g, 'house', g.houses[0].colour, 8, 3, [0, 1], 0);
  addBuilding(g, 'house', g.houses[0].colour, 8, 11, [0, -1], 0);
  // clockwise all round
  const pts = [];
  for (let x = 4; x < 12; x++) pts.push([[x, 4], [x + 1, 4]]);
  for (let y = 4; y < 10; y++) pts.push([[12, y], [12, y + 1]]);
  for (let x = 12; x > 4; x--) pts.push([[x, 10], [x - 1, 10]]);
  for (let y = 10; y > 4; y--) pts.push([[4, y], [4, y - 1]]);
  for (const [a, b] of pts) assert.ok(paint(g, 'oneway', a, b).ok, a + '>' + b);
  run(g, 20 * 60 * 4, (game, i) => {
    if (i % 3) return;
    const a = auditCars(game);
    assert.equal(a.overlaps, 0, 'overlap at step ' + game.time.step);
    assert.equal(a.nan, 0);
  });
  assert.ok(g.trips > 8, 'trips ' + g.trips);
  assert.equal(g.stats.stranded, 0);
  // every car only ever drove the way the street goes
  for (const c of g.cars) if (c.e) assert.ok(RT(g).graph.edges.has(c.e));
});

test('fast lane: 1.4x speed both ways, refunded when erased', () => {
  const g = ring();
  assert.ok(paint(g, 'fast', [5, 4], [6, 4]).ok);
  assert.equal(g.inventory.fast, INV.fast - 1);
  assert.ok(Math.abs(edge(g, [5, 4], [6, 4]).vmax - T.V_ROAD * T.FAST_SPEED) < 1e-9);
  assert.ok(Math.abs(edge(g, [6, 4], [5, 4]).vmax - T.V_ROAD * T.FAST_SPEED) < 1e-9);
  assert.equal(edge(g, [6, 4], [7, 4]).vmax, T.V_ROAD);
  assert.equal(paint(g, 'fast', [6, 4], [5, 4]).reason, 'Already a fast lane');
  assert.ok(act(g, { type: 'erase', tile: [5, 4] }).ok);
  assert.equal(g.inventory.fast, INV.fast, 'the fast lane tile comes back');
});

// a plus shaped crossing at (10,10)
function plus() {
  const g = createGame(blankMap(26, 22, {
    start: { house: { x: 3, y: 10, door: [1, 0] }, work: { x: 17, y: 10, door: [-1, 0] } },
  }), 5, { noOver: true, noSpawn: true, flood: true, inventory: INV });
  line(g, [4, 10], [16, 10]);
  line(g, [10, 4], [10, 16]);
  addBuilding(g, 'house', 'cyan', 10, 3, [0, 1], 0);
  addBuilding(g, 'work', 'cyan', 10, 17, [0, -1], 0);
  addBuilding(g, 'house', g.houses[0].colour, 2, 4, [0, 1], 0);
  return g;
}

test('priority sign: main road never stops, side roads do; click again to turn it', () => {
  const g = plus();
  assert.equal(act(g, { type: 'sign', tile: [10, 9] }).reason, 'Needs a crossing of 3 roads');
  assert.ok(act(g, { type: 'sign', tile: [10, 10] }).ok);
  assert.equal(g.inventory.sign, INV.sign - 1);
  const s = g.signs[0];
  const node = () => RT(g).graph.nodes.get(tkey(10, 10));
  assert.equal(node().sign, s);
  const main = s.line, side = (main + 2) % 4;
  assert.equal(mustStop(node(), main, main), false, 'main road goes straight on');
  assert.equal(mustStop(node(), main + 4, side), false, 'main road turning off does not stop either');
  assert.equal(mustStop(node(), side, side), true, 'side road stops');
  assert.ok(act(g, { type: 'sign', tile: [10, 10] }).ok, 'click again');
  assert.equal(g.signs[0].line, side, 'it turned to the other road');
  assert.equal(g.inventory.sign, INV.sign - 1, 'turning is free');
  assert.equal(act(g, { type: 'light', tile: [10, 10] }).reason, 'Remove the sign first');
  assert.equal(act(g, { type: 'sign', tile: [10, 10], line: 1 }).reason, 'No road that way');
  // undo takes it back
  assert.ok(act(g, { type: 'unplace', what: 'sign', tile: [10, 10] }).ok);
  assert.equal(g.signs.length, 0); assert.equal(g.inventory.sign, INV.sign);
});

test('priority sign: stays on a T (the stem may have priority), goes with the crossing', () => {
  const g = plus();
  assert.ok(act(g, { type: 'sign', tile: [10, 10], line: 0 }).ok);
  // lose the north arm: still a T, the N-S road is now just the stem
  assert.ok(act(g, { type: 'erase', tile: [10, 9] }).ok);
  assert.equal(g.signs.length, 1);
  assert.equal(g.signs[0].line, 0, 'still on the stem');
  assert.equal(mustStop(RT(g).graph.nodes.get(tkey(10, 10)), 6, 6), true, 'the through road now stops');
  assert.ok(act(g, { type: 'erase', tile: [10, 11] }).ok);
  assert.equal(g.signs.length, 0, 'a plain road is no crossing');
  assert.equal(g.inventory.sign, INV.sign);
});

test('priority sign: traffic through it never overlaps and keeps moving', () => {
  const g = plus();
  assert.ok(act(g, { type: 'sign', tile: [10, 10] }).ok);
  let worst = 0;
  run(g, 20 * 60 * 5, (game, i) => {
    if (i % 2) return;
    const a = auditCars(game);
    assert.equal(a.overlaps, 0, 'overlap at step ' + game.time.step);
    worst = Math.max(worst, a.maxIdle);
  });
  assert.ok(g.trips > 12, 'trips ' + g.trips);
  assert.ok(worst < 60, 'longest wait ' + worst);
});

test('saves keep one-ways, fast lanes and signs; old saves load with none', () => {
  const g = plus();
  assert.ok(act(g, { type: 'sign', tile: [10, 10] }).ok);
  assert.ok(paint(g, 'fast', [5, 10], [6, 10]).ok);
  const g2 = load(serialize(g));
  assert.equal(g2.signs.length, 1);
  assert.ok(RT(g2).graph.nodes.get(tkey(10, 10)).sign);
  assert.ok(edge(g2, [5, 10], [6, 10]).vmax > T.V_ROAD);
  const old = JSON.parse(serialize(g));
  delete old.signs; delete old.inventory.oneway; delete old.inventory.sign; delete old.inventory.fast;
  const g3 = load(JSON.stringify(old));
  assert.deepEqual(g3.signs, []);
  assert.equal(g3.inventory.oneway, 0); assert.equal(g3.inventory.sign, 0); assert.equal(g3.inventory.fast, 0);
});
