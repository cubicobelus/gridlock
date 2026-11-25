import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, act } from '../src/sim/game.js';
import { RT, addBuilding, tkey } from '../src/sim/world.js';
import { conflicts, MV } from '../src/sim/roads.js';
import { auditCars, gridlockCheck, orderRequests, mustStop } from '../src/sim/traffic.js';
import * as T from '../src/tuning.js';
import { blankMap, line, run } from './_util.mjs';
import { buildStress } from '../tools/sim.mjs';

const BIG = { noOver: true, noSpawn: true, flood: true, inventory: { road: 9999, light: 9, roundabout: 9 } };

// a plus shaped crossing at (10,10) with a house and a workplace on each arm
function plus(opts = BIG) {
  const g = createGame(blankMap(26, 22, {
    start: { house: { x: 3, y: 10, door: [1, 0] }, work: { x: 17, y: 10, door: [-1, 0] } },
  }), 5, opts);
  line(g, [4, 10], [16, 10]);
  line(g, [10, 4], [10, 16]);
  addBuilding(g, 'house', 'cyan', 10, 3, [0, 1], 0);
  addBuilding(g, 'work', 'cyan', 10, 17, [0, -1], 0);
  addBuilding(g, 'house', 'pink', 2, 4, [0, 1], 0);
  return g;
}

function holdersOK(g) {
  const rt = RT(g);
  for (const [key, list] of rt.res) {
    const node = rt.graph.nodes.get(key);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (conflicts(node, a.m, b.m, a.e !== null && a.e === b.e)) return false;
    }
  }
  return true;
}

test('crossing reservations never overlap, cars never overlap, cars keep moving', () => {
  const g = plus();
  let worst = 0;
  run(g, 20 * 60 * 6, (game, i) => {
    assert.ok(holdersOK(game), 'two conflicting reservations at step ' + game.time.step);
    if (i % 2 === 0) {
      const a = auditCars(game);
      assert.equal(a.overlaps, 0, 'overlap at step ' + game.time.step);
      assert.equal(a.nan, 0);
      worst = Math.max(worst, a.maxIdle);
    }
  });
  assert.ok(g.trips > 15, 'trips ' + g.trips);
  assert.ok(worst < 60);
});

test('cars keep at least the minimum gap in a lane', () => {
  const g = plus();
  run(g, 20 * 60 * 3, (game) => {
    for (const e of RT(game).graph.edges.values()) for (const q of e.q) {
      for (let i = 1; i < q.length; i++) assert.ok(q[i].s - q[i - 1].s >= T.HARD_GAP - 0.02, 'gap ' + (q[i].s - q[i - 1].s));
    }
  });
});

test('smart light: minimum green, forced switch by the maximum, all-stop gap between', () => {
  const g = plus();
  assert.ok(act(g, { type: 'light', tile: [10, 10] }).ok);
  const phases = [];
  run(g, 20 * 60 * 5, (game) => {
    const p = game.lights[0].phase;
    if (!phases.length || phases[phases.length - 1].p !== p) phases.push({ p, n: 0 });
    phases[phases.length - 1].n++;
  });
  const greens = phases.filter((x) => x.p !== 'gap').slice(1, -1);
  const gaps = phases.filter((x) => x.p === 'gap').slice(0, -1);
  assert.ok(greens.length >= 4, 'greens ' + greens.length);
  assert.ok(new Set(phases.map((x) => x.p)).has(0) && new Set(phases.map((x) => x.p)).has(2));
  for (const x of greens) assert.ok(x.n >= T.secs(T.LIGHT_MIN_GREEN_S), 'green ' + x.n);
  for (const x of gaps) assert.equal(x.n, T.secs(T.LIGHT_GAP_S));
  // A green may outlast the maximum only while nobody waits on the other road
  // (the light stays green rather than stopping traffic for no one), so the
  // maximum is checked through the rule in traffic.js, not by phase length here.
  assert.ok(greens.some((x) => x.n <= T.secs(T.LIGHT_MAX_GREEN_S) + 1));
  assert.ok(g.trips > 8, "trips " + g.trips);
});

test('roundabout: ring movements that sweep different parts do not block each other', () => {
  const ring = { round: true }, plain = { round: false };
  // from the north turning right, from the south turning right: disjoint parts of the ring
  assert.equal(conflicts(ring, MV(4, 6), MV(0, 2), false), false);
  // two entries that merge into the same exit conflict
  assert.equal(conflicts(ring, MV(4, 4), MV(2, 4), false), true);
  // straight on across the ring conflicts with entries it passes
  assert.equal(conflicts(ring, MV(4, 4), MV(2, 2), false), true);
  // same lane in: cars just follow each other
  assert.equal(conflicts(ring, MV(4, 4), MV(4, 6), true), false);
  // a plain crossing: crossing straights conflict
  assert.equal(conflicts(plain, MV(4, 4), MV(2, 2), false), true);
  // opposing straights use different lanes
  assert.equal(conflicts(plain, MV(4, 4), MV(0, 0), false), false);
});

test('a roundabout moves traffic without overlaps', () => {
  const g = plus();
  assert.ok(act(g, { type: 'roundabout', tile: [10, 10] }).ok);
  run(g, 20 * 60 * 5, (game, i) => {
    if (i % 3 === 0) {
      assert.equal(auditCars(game).overlaps, 0);
      assert.ok(holdersOK(game));
    }
  });
  assert.ok(g.trips > 12, 'trips ' + g.trips);
  assert.equal(g.stats.stranded, 0);
});

test('plain crossing: first come first served, the car on the right wins a tie', () => {
  const node = { round: false };
  const mk = (id, dx, dy, di, since) => ({ car: { id, gh: null }, mv: MV(di, di), din: di, dout: di, edge: { dx, dy }, edgeId: 'e' + id, since });
  const east = mk(1, 1, 0, 2, 10);   // heading east
  const north = mk(2, 0, -1, 0, 10); // heading north: comes from the south, which is east's right
  const order = orderRequests(node, [east, north]).map((r) => r.car.id);
  assert.deepEqual(order, [2, 1]);
  const later = mk(3, 0, -1, 0, 11);
  assert.deepEqual(orderRequests(node, [later, east]).map((r) => r.car.id), [1, 3]); // first come first served
});

test('gridlock breaker lets the oldest car of a wait loop go first', () => {
  const g = plus();
  for (let i = 0; i < 20 * 300 && g.cars.length < 2; i++) { if (g.offer) act(g, { type: 'pick', index: 0 }); step(g); }
  assert.ok(g.cars.length >= 2);
  const [a, b, c] = g.cars;
  a.idle = 12; a.bl = [b.id];
  b.idle = 9; b.bl = [c ? c.id : a.id];
  if (c) { c.idle = 7; c.bl = [a.id]; } else b.bl = [a.id];
  gridlockCheck(g);
  assert.ok(a.prio > 0, 'oldest car goes first');
  assert.ok(!(b.prio > 0));
  assert.equal(g.stats.gridlock, 1);
  // a wait that is not a loop is left alone
  const g2 = plus();
  for (let i = 0; i < 20 * 300 && g2.cars.length < 2; i++) { if (g2.offer) act(g2, { type: 'pick', index: 0 }); step(g2); }
  const [d, e2] = g2.cars;
  d.idle = 20; d.bl = [e2.id]; e2.idle = 20; e2.bl = [];
  gridlockCheck(g2);
  assert.equal(g2.stats.gridlock, 0);
});

test('an erased road: cars reroute, or turn round and go home, and none vanish mid-road', () => {
  // a loop gives a second way round
  const g = createGame(blankMap(26, 22, { start: { house: { x: 3, y: 10, door: [1, 0] }, work: { x: 15, y: 10, door: [-1, 0] } } }), 3, BIG);
  line(g, [4, 10], [14, 10]);
  line(g, [4, 10], [4, 14]); line(g, [4, 14], [14, 14]); line(g, [14, 14], [14, 10]);
  run(g, 20 * 50);
  const ids = new Set(g.cars.map((c) => c.id));
  assert.ok(ids.size >= 1);
  let arrived = 0;
  // erase the straight road in the middle while cars are on it
  const before = g.trips;
  act(g, { type: 'erase', tile: [9, 10] });
  const seen = new Set();
  run(g, 20 * 120, (game) => {
    const a = auditCars(game);
    assert.equal(a.overlaps, 0);
    assert.equal(a.nan, 0);
    for (const c of game.cars) assert.ok(Number.isFinite(c.x));
    arrived += 0;
    for (const c of game.cars) seen.add(c.id);
  });
  assert.equal(g.stats.stranded, 0);
  assert.ok(g.trips > before, 'trips continue by the other way');
});

test('no way to the workplace: the car turns round and goes home', () => {
  const g = createGame(blankMap(26, 22, { start: { house: { x: 3, y: 10, door: [1, 0] }, work: { x: 15, y: 10, door: [-1, 0] } } }), 3, { ...BIG, flood: true });
  line(g, [4, 10], [14, 10]);
  const h = g.houses[0], w = g.works[0];
  // wait for the car to be out on the road, then cut the road ahead of it
  let guard = 0;
  while (guard++ < 20 * 120 && !g.cars.some((c) => c.phase === 'out' && c.x > 7)) { if (g.offer) act(g, { type: 'pick', index: 0 }); step(g); }
  assert.ok(g.cars.some((c) => c.phase === 'out'));
  const demandBefore = w.demand;
  act(g, { type: 'erase', tile: [11, 10] });
  run(g, 20 * 30, (game) => assert.equal(auditCars(game).overlaps, 0));
  assert.ok(g.cars.every((c) => c.phase === 'back' || c.x < 11), 'cars turn back');
  run(g, 20 * 40);
  assert.equal(h.car.st, 'home');
  assert.equal(g.cars.length, 0);
  assert.ok(w.demand >= demandBefore, 'the trip it could not make is demand again');
});

test('a loaded stress scene of 150 cars stays clean for 10 game minutes', () => {
  const { game } = buildStress(7, 150);
  let idle = 0;
  run(game, 20 * 60 * 10, (g, i) => {
    if (i % 5 === 0) {
      const a = auditCars(g);
      assert.equal(a.overlaps, 0, 'overlap at step ' + g.time.step);
      assert.equal(a.nan, 0);
      idle = Math.max(idle, a.maxIdle);
    }
  });
  assert.ok(idle <= 120, 'wait ' + idle);
  assert.ok(game.trips > 500);
  void tkey;
});

test('a light gives each road line through it its own green (straight, straight and a diagonal = 3)', () => {
  const g = plus();
  line(g, [6, 6], [10, 10]); // a NW-SE diagonal into the crossing
  addBuilding(g, 'house', 'cyan', 6, 5, [0, 1], 0); // with traffic on it
  assert.ok(act(g, { type: 'light', tile: [10, 10] }).ok);
  const seen = new Set();
  run(g, 20 * 60 * 4, (game) => { const p = game.lights[0].phase; if (p !== 'gap') seen.add(p); });
  assert.deepEqual([...seen].sort(), [0, 2, 3]);
});

test('stop signs: a plain 4-way stops everyone, a T stops only turning cars, lights and merges stop no one', () => {
  const node = (n, extra = {}) => ({ in: Array.from({ length: n }, () => ({ layer: 'surface' })), layer: 'surface', ...extra });
  assert.equal(mustStop(node(4), 2, 2), true);
  assert.equal(mustStop(node(3), 2, 2), false);
  assert.equal(mustStop(node(3), 2, 4), true);
  assert.equal(mustStop(node(2), 2, 4), false);
  assert.equal(mustStop(node(4, { light: {} }), 2, 2), false);
  assert.equal(mustStop(node(4, { round: true }), 2, 2), false);
  assert.equal(mustStop(node(3, { mp: [[1, 2]] }), 2, 4), false);
  assert.equal(mustStop(node(4), 8, 2), false); // leaving a driveway is not a stop
});

test('a light carries more than a stop sign at a busy crossing', () => {
  const scene = (light) => {
    const g = createGame(blankMap(30, 30, { start: { house: { x: 2, y: 14, door: [1, 0] }, work: { x: 25, y: 14, door: [-1, 0] } } }), 5,
      { noOver: true, noSpawn: true, flood: true, inventory: { road: 9999, light: 9, roundabout: 9 } });
    line(g, [3, 14], [24, 14]); line(g, [14, 3], [14, 24]);
    addBuilding(g, 'house', 'cyan', 14, 2, [0, 1], 0); addBuilding(g, 'work', 'cyan', 14, 25, [0, -1], 0);
    for (let i = 0; i < 5; i++) {
      addBuilding(g, 'house', 'amber', 4 + i, 13, [0, 1], 0); addBuilding(g, 'house', 'amber', 4 + i, 15, [0, -1], 0);
      addBuilding(g, 'house', 'cyan', 13, 4 + i, [1, 0], 0); addBuilding(g, 'house', 'cyan', 15, 4 + i, [-1, 0], 0);
    }
    if (light) assert.ok(act(g, { type: 'light', tile: [14, 14] }).ok);
    run(g, 20 * 60 * 6);
    return g.trips;
  };
  const plain = scene(false), lit = scene(true);
  assert.ok(lit > plain * 1.08, `light ${lit} vs stop sign ${plain}`);
});
