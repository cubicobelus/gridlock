import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, act, drainEvents } from '../src/sim/game.js';
import { RT, addBuilding } from '../src/sim/world.js';
import { ringStep, demandRate, onArrive, demandStep, idealCycle } from '../src/sim/demand.js';
import * as T from '../src/tuning.js';
import { blankMap, line, run } from './_util.mjs';

const mk = (opts = {}, over = {}) => createGame(blankMap(30, 20, over), 1, { noSpawn: true, ...opts });

test('ring: waiting demand beyond the grace (9 dots) fills per second per extra trip', () => {
  const g = mk();
  const w = g.works[0];
  w.demand = T.GRACE + 2; // two over the grace
  for (let i = 0; i < 20 * 10; i++) ringStep(g, w, T.DT);
  assert.ok(Math.abs(w.ring - T.RING_FILL_PER_S * 2 * 10) < 1e-9, 'ring ' + w.ring);
  w.demand = T.GRACE; // at the grace it drains
  w.ring = 0.5;
  for (let i = 0; i < 20 * 10; i++) ringStep(g, w, T.DT);
  assert.ok(Math.abs(w.ring - (0.5 - 0.02 * 10)) < 1e-9, 'ring ' + w.ring);
  w.demand = 0; w.ring = 0.01;
  ringStep(g, w, T.DT);
  assert.equal(w.ring, 0.01 - 0.02 * T.DT < 0 ? 0 : 0.01 - 0.02 * T.DT);
  assert.equal(T.GRACE, 9);
});

test('a full ring ends the run, and the warnings fire once going up', () => {
  const g = mk();
  line(g, [3, 2], [8, 2]);
  const w = g.works[0];
  w.demand = 13; w.ring = 0.7;
  const seen = [];
  let guard = 0;
  while (!g.over && guard++ < 20 * 200) {
    w.demand = 13;
    if (g.offer) act(g, { type: 'pick', index: 0 });
    step(g);
    for (const e of drainEvents(g)) seen.push(e);
  }
  assert.ok(g.over, 'game over');
  assert.equal(g.over.workId, w.id);
  assert.equal(g.over.day, g.time.day);
  const warns = seen.filter((e) => e.type === 'warn');
  assert.deepEqual(warns.map((e) => e.level), [1, 2]);
  assert.equal(seen.filter((e) => e.type === 'over').length, 1);
  const t = g.time.step;
  step(g);
  assert.equal(g.time.step, t, 'no steps after game over');
});

test('demand: a trip every 8 s, every 5 s after the upgrade (when houses can keep up)', () => {
  const g = mk();
  for (let i = 0; i < 12; i++) addBuilding(g, 'house', 'amber', 4 + i, 8, [0, 1], 0);
  const w = g.works[0];
  g.time.day = 80; // load at its maximum
  assert.ok(Math.abs(demandRate(g, w) - 1 / 8) < 1e-9);
  w.tier = 2;
  assert.ok(Math.abs(demandRate(g, w) - 1 / 5) < 1e-9);
  // few houses: the rate follows the houses (about one trip per house cycle)
  const g2 = mk();
  const rate = demandRate(g2, g2.works[0]);
  assert.ok(rate < 1 / 8 && rate > 0);
  assert.ok(Math.abs(rate - T.DEMAND_LOAD_BASE / idealCycle(g2, g2.works[0])) < 1e-9);
});

test('a workplace upgrades after 150 trips', () => {
  const g = mk();
  const h = g.houses[0], w = g.works[0];
  const car = (n) => ({ id: h.id, colour: h.colour, hid: h.id, wid: w.id, phase: 'out', t0: g.time.step, ideal: 2 });
  g.time.step = 100;
  for (let i = 0; i < T.UPGRADE_TRIPS - 1; i++) onArrive(g, car(i));
  assert.equal(w.tier, 1);
  assert.equal(w.trips, 149);
  onArrive(g, car(0));
  assert.equal(w.tier, 2);
  assert.ok(drainEvents(g).some((e) => e.type === 'upgrade' && e.workId === w.id));
  assert.equal(g.trips, 150);
});

test('score: each trip earns ideal time over actual time, capped at 1', () => {
  const g = mk();
  const h = g.houses[0], w = g.works[0];
  g.time.step = 200;
  // ideal 4 s, actual 8 s -> 0.5
  onArrive(g, { id: h.id, colour: 'amber', hid: h.id, wid: w.id, phase: 'out', t0: 200 - 8 * 20, ideal: 4 });
  assert.ok(Math.abs(g.score - 0.5) < 1e-9);
  // faster than ideal counts as 1
  onArrive(g, { id: h.id, colour: 'amber', hid: h.id, wid: w.id, phase: 'out', t0: 200 - 2 * 20, ideal: 4 });
  assert.ok(Math.abs(g.score - 1.5) < 1e-9);
  assert.ok(Math.abs(g.avgCommute - (8 + 2) / 2) < 1e-9);
  assert.equal(g.trips, 2);
  const arrive = drainEvents(g).filter((e) => e.type === 'arrive');
  assert.equal(arrive.length, 2);
  assert.equal(arrive[0].colour, 'amber');
});

test('a house sends its car to the reachable workplace with the best mix of waiting demand and distance', () => {
  const g = mk();
  const w1 = g.works[0];
  const near = addBuilding(g, 'work', 'amber', 12, 2, [-1, 0], 0);
  const far = addBuilding(g, 'work', 'amber', 25, 14, [0, -1], 0);
  const cut = addBuilding(g, 'work', 'amber', 12, 14, [-1, 0], 0); // never connected
  line(g, [3, 2], [8, 2]);          // house door (3,2) -> w1 door (8,2) ... and on
  line(g, [3, 2], [3, 5]); line(g, [3, 5], [25, 5]); line(g, [25, 5], [25, 13]);
  line(g, [11, 5], [11, 2]);
  const h = g.houses[0];
  w1.demand = 0; near.demand = 1; far.demand = 6; cut.demand = 99;
  const rt = RT(g);
  g.started = true;
  // run the dispatcher by hand
  g.time.step = 10 - (h.id % 10); // dispatch slot
  h.car.t = 0;
  demandStep(g);
  assert.equal(g.launch.length, 1);
  assert.equal(g.launch[0].wid, far.id, 'most waiting demand wins');
  assert.equal(far.demand, 5);
  assert.equal(cut.demand, 99, 'unreachable workplace is ignored');
  assert.ok(rt.byId.get(far.id));
});

test('a car stays 8 s at work, then drives home and rests 4 s', () => {
  const g = mk({ flood: true });
  line(g, [3, 2], [8, 2]);
  const h = g.houses[0];
  let stayStart = -1, stayEnd = -1, homeAt = -1, restEnd = -1;
  let prev = h.car.st;
  for (let i = 0; i < 20 * 120; i++) {
    if (g.offer) act(g, { type: 'pick', index: 0 });
    step(g);
    const st = h.car.st;
    if (st !== prev) {
      if (st === 'stay' && stayStart < 0) stayStart = g.time.step;
      if (prev === 'stay' && stayEnd < 0) stayEnd = g.time.step;
      if (st === 'home' && prev === 'back' && homeAt < 0) homeAt = g.time.step;
      if (prev === 'home' && homeAt > 0 && restEnd < 0) restEnd = g.time.step;
      prev = st;
    }
  }
  assert.ok(stayStart > 0 && stayEnd > 0 && homeAt > 0 && restEnd > 0);
  assert.ok(stayEnd - stayStart >= T.secs(T.STAY_S) && stayEnd - stayStart <= T.secs(T.STAY_S) + 11, 'stay ' + (stayEnd - stayStart));
  assert.ok(restEnd - homeAt >= T.secs(T.REST_S), 'rest ' + (restEnd - homeAt));
});

test('the clock only starts with the first road', () => {
  const g = mk();
  for (let i = 0; i < 100; i++) step(g);
  assert.equal(g.time.step, 0);
  assert.equal(g.started, false);
  line(g, [3, 2], [4, 2]);
  assert.equal(g.started, true);
  step(g);
  assert.equal(g.time.step, 1);
  assert.deepEqual(Object.keys(g.time).sort(), ['day', 'dayFrac', 'step', 'weekday']);
});
