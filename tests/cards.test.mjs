import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, act, canAct, drainEvents } from '../src/sim/game.js';
import { openOffer, poolFor, makeCard } from '../src/sim/cards.js';
import { demandRate } from '../src/sim/demand.js';
import * as T from '../src/tuning.js';
import { blankMap, line, loadMap, run } from './_util.mjs';

const mkGame = (terrainFn, seed = 1, over = {}) => {
  const m = blankMap(30, 20, over);
  if (terrainFn) terrainFn(m.terrain);
  return createGame(m, seed, { noSpawn: true });
};

test('pool follows the terrain: bridges need water, tunnels need hill or water', () => {
  const flat = blankMap(30, 20);
  assert.deepEqual(poolFor({}, flat.terrain).sort(), ['fast', 'highway', 'light', 'oneway', 'roundabout', 'sign']);
  const water = blankMap(30, 20); water.terrain[5] = '..~~'.padEnd(30, '.');
  assert.deepEqual(poolFor({}, water.terrain).sort(), ['bridge', 'fast', 'highway', 'light', 'oneway', 'roundabout', 'sign', 'tunnel']);
  const hill = blankMap(30, 20); hill.terrain[5] = '..^^'.padEnd(30, '.');
  assert.deepEqual(poolFor({}, hill.terrain).sort(), ['fast', 'highway', 'light', 'oneway', 'roundabout', 'sign', 'tunnel']);
  assert.deepEqual(poolFor(loadMap('plain'), loadMap('plain').terrain).sort(), ['fast', 'highway', 'light', 'oneway', 'roundabout', 'sign']);
  assert.ok(poolFor({ mainTool: 'bridge' }, loadMap('river').terrain).includes('bridge'));
  assert.ok(poolFor({ mainTool: 'tunnel' }, loadMap('ridge').terrain).includes('tunnel'));
});

test('an offer is 3 different cards, and every card is something the map can use', () => {
  const g = mkGame((t) => { t[5] = '..^^~~'.padEnd(30, '.'); });
  const pool = poolFor(g.def, g.map.terrain);
  for (let i = 0; i < 300; i++) {
    g.offer = null; g.rng.s = 1000 + i;
    openOffer(g);
    assert.equal(g.offer.length, 3);
    assert.equal(new Set(g.offer.map((c) => c.title)).size, 3);
    for (const c of g.offer) {
      assert.ok(['light', 'roundabout', 'bridge', 'tunnel', 'highway', 'oneway', 'sign', 'fast', 'road'].includes(c.tool));
      assert.equal(typeof c.title, 'string');
      assert.equal(typeof c.give, 'string');
      assert.ok(c.downside === null || typeof c.downside === 'string');
      assert.ok(Number.isInteger(c.road));
      if (c.tool !== 'road') assert.ok(pool.includes(c.tool));
    }
    assert.ok(g.offer.filter((c) => c.downside).length <= 1, 'at most one downside');
  }
});

test('card road rolls around the base: a third either way, middle values likelier, same average', () => {
  const g = mkGame(null);
  for (const tool of ['light', 'roundabout', 'highway', 'oneway', 'sign', 'fast', 'road']) {
    const base = T.CARD_ROAD[tool], span = Math.round(base * T.CARD_ROLL);
    let sum = 0, mid = 0, edge = 0;
    const n = 3000;
    for (let i = 0; i < n; i++) {
      const c = makeCard(tool, g.rng);
      assert.ok(Number.isInteger(c.road) && c.road >= base - span && c.road <= base + span, tool + ' ' + c.road);
      assert.ok(c.give.includes(String(c.road)), 'the card shows its exact road: ' + c.give);
      sum += c.road;
      if (c.road === base) mid++;
      if (Math.abs(c.road - base) === span) edge++;
    }
    assert.ok(Math.abs(sum / n - base) < 0.3, tool + ' average ' + sum / n);
    assert.ok(mid > edge, tool + ' middle likelier');
  }
  // without an rng a card gives exactly the base (tests, triggers)
  assert.equal(makeCard('light').road, T.CARD_ROAD.light);
});

test('tool cards give their count: 6 one-way tiles, 6 fast lane tiles, 2 signs', () => {
  const g = mkGame(null);
  g.offer = [makeCard('oneway'), makeCard('fast'), makeCard('sign')];
  act(g, { type: 'pick', index: 0 }); assert.equal(g.inventory.oneway, T.CARD_COUNT.oneway);
  g.offer = [makeCard('oneway'), makeCard('fast'), makeCard('sign')];
  act(g, { type: 'pick', index: 1 }); assert.equal(g.inventory.fast, T.CARD_COUNT.fast);
  g.offer = [makeCard('oneway'), makeCard('fast'), makeCard('sign')];
  act(g, { type: 'pick', index: 2 }); assert.equal(g.inventory.sign, T.CARD_COUNT.sign);
  assert.match(makeCard('oneway').give, /^6 one-way tiles \+ 9 road$/);
  assert.match(makeCard('sign').give, /^2 priority signs \+ 9 road$/);
});

test('the main tool shows up twice as often, downsides about one offer in five', () => {
  const g = mkGame(null, 1, { mainTool: 'roundabout' });
  const n = 4000;
  const count = { light: 0, roundabout: 0, highway: 0, road: 0 };
  let down = 0;
  for (let i = 0; i < n; i++) {
    g.offer = null; g.rng.s = 7 + i * 13;
    openOffer(g);
    for (const c of g.offer) { if (c.downside) down++; else count[c.tool]++; }
  }
  assert.ok(count.roundabout > count.light * 1.2, JSON.stringify(count));
  assert.ok(count.roundabout > count.highway * 1.2 && count.roundabout > count.road * 1.2, JSON.stringify(count));
  assert.ok(down / n > 0.15 && down / n < 0.25, 'downside rate ' + down / n);
});

test('card amounts come from tuning and are added on pick', () => {
  assert.equal(makeCard('light').road, T.CARD_ROAD.light);
  assert.equal(makeCard('roundabout').road, T.CARD_ROAD.roundabout);
  assert.equal(makeCard('bridge').road, T.CARD_ROAD.bridge);
  assert.equal(makeCard('tunnel').road, T.CARD_ROAD.tunnel);
  assert.equal(makeCard('highway').road, T.CARD_ROAD.highway);
  assert.equal(makeCard('road').road, T.CARD_ROAD.road);
  const g = mkGame(null, 1, { startRoad: 0 });
  g.offer = [makeCard('light'), makeCard('highway'), makeCard('road')];
  assert.deepEqual(act(g, { type: 'pick', index: 0 }), { ok: true });
  assert.equal(g.inventory.light, 1); assert.equal(g.inventory.road, T.CARD_ROAD.light); assert.equal(g.offer, null);
  g.offer = [makeCard('light'), makeCard('highway'), makeCard('road')];
  act(g, { type: 'pick', index: 1 });
  assert.equal(g.inventory.highway, 1); assert.equal(g.inventory.road, T.CARD_ROAD.light + T.CARD_ROAD.highway);
  g.offer = [makeCard('light'), makeCard('highway'), makeCard('road')];
  act(g, { type: 'pick', index: 2 });
  assert.equal(g.inventory.road, T.CARD_ROAD.light + T.CARD_ROAD.highway + T.CARD_ROAD.road);
  assert.equal(act(g, { type: 'pick', index: 0 }).ok, false); // nothing to pick any more
  g.offer = [makeCard('light')];
  assert.equal(canAct(g, { type: 'pick', index: 3 }).ok, false);
});

test('downside A: road now, demand +15% for DOWNSIDE_A_DAYS days', () => {
  const g = mkGame(null, 1, { startRoad: 4 });
  line(g, [3, 2], [4, 2]);
  const w = g.works[0];
  const base = demandRate(g, w);
  g.offer = [{ tool: 'road', road: 60, title: 'x', give: 'x', downside: 'd', kind: 'A' }];
  const roadBefore = g.inventory.road;
  act(g, { type: 'pick', index: 0 });
  assert.equal(g.inventory.road, roadBefore + 60);
  assert.ok(Math.abs(demandRate(g, w) / base - T.DOWNSIDE_A_DEMAND) < 1e-9);
  g.time.day += T.DOWNSIDE_A_DAYS; // the boost is over
  assert.ok(Math.abs(demandRate(g, w) / base - 1) < 0.3); // only the normal daily growth is left
  g.time.day = T.DOWNSIDE_A_DAYS;
  assert.ok(demandRate(g, w) > base);
});

test('downside B: two tools, and the next two buildings appear at once', () => {
  const g = createGame(blankMap(30, 20), 1);
  g.started = true;
  const before = g.houses.length + g.works.length;
  const card = makeCard('light');
  g.offer = [{ tool: 'light', tools: ['light', 'highway'], road: 0, title: 'Double tools', give: 'x', downside: 'd', kind: 'B' }];
  act(g, { type: 'pick', index: 0 });
  assert.equal(g.inventory.light, 1);
  assert.equal(g.inventory.highway, 1);
  assert.equal(g.houses.length + g.works.length, before + 2);
  assert.ok(card);
  // and those days do not spawn again
  const after = g.houses.length + g.works.length;
  g.time.step = 1199;
  step(g); // day 2
  step(g);
  assert.equal(g.houses.length + g.works.length, after);
});

test('a trigger forces its tool into the next offer', () => {
  const g = loadFor('river');
  g.forced = ['bridge'];
  for (let i = 0; i < 100; i++) {
    g.offer = null; g.rng.s = 99 + i; g.forced = ['bridge'];
    openOffer(g);
    assert.ok(g.offer.some((c) => c.tool === 'bridge' && !c.downside), 'bridge missing at ' + i);
    assert.deepEqual(g.forced, []);
  }
});
function loadFor(id) { return createGame(loadMap(id), 1, { noSpawn: true }); }

test('the river and ridge maps and sprawl guarantee their tool when the next zone opens', () => {
  for (const [id, zone, tool] of [['river', 'east', 'bridge'], ['ridge', 'east', 'tunnel'], ['sprawl', 'ne', 'highway']]) {
    const m = loadMap(id);
    const z = m.zones.find((q) => q.name === zone);
    assert.ok(m.triggers.some((t) => t.when === 'zoneOpens' && t.zone === zone && t.give === tool), id);
    const g = createGame(m, 1);
    g.started = true;
    assert.deepEqual(g.forced, []);
    // jump to the day it opens
    g.time.step = (z.open - 1) * T.STEPS_PER_DAY - 1;
    g.time.day = z.open - 1;
    step(g);
    assert.equal(g.time.day, z.open);
    assert.ok(g.forced.includes(tool), id + ' forced ' + g.forced);
  }
});

test('first offer on the first trip, then one every Sunday; the clock waits while it is open', () => {
  const g = createGame(blankMap(30, 20, { startRoad: 40 }), 4, { noSpawn: true, noOver: true });
  line(g, [3, 2], [8, 2]);
  const opened = [];
  let guard = 0;
  while (g.time.day < 22 && guard++ < 20 * 60 * 25) {
    if (g.offer) {
      opened.push({ day: g.time.day, weekday: g.time.weekday, trips: g.trips });
      const stepAt = g.time.step;
      step(g); step(g);
      assert.equal(g.time.step, stepAt, 'no time passes while an offer is open');
      act(g, { type: 'pick', index: 0 });
    }
    step(g);
  }
  assert.ok(opened.length >= 4, JSON.stringify(opened));
  assert.equal(opened[0].trips, 1, 'first offer on the first trip');
  assert.equal(opened[0].weekday < 6 || opened[0].day < 7, true);
  const sundays = opened.slice(1);
  for (const o of sundays) assert.equal(o.weekday, 6);
  assert.deepEqual(sundays.map((o) => o.day), [7, 14, 21].slice(0, sundays.length));
  assert.ok(drainEvents(g).filter((e) => e.type === 'offer').length >= 4);
});

test('every Sunday brings WEEKLY_ROAD road on top of the card offer', () => {
  const g = mkGame(null, 1, { startRoad: 4 });
  line(g, [3, 2], [4, 2]);
  g.offer = null; g.offersGiven = 1;
  const before = g.inventory.road;
  let got = 0;
  while (g.time.day < 7) { step(g); if (g.offer) { got++; break; } }
  assert.equal(got, 1);
  assert.equal(g.inventory.road, before + T.WEEKLY_ROAD);
});

test('buildings arrive one at a time: one a day early on, every 5th a workplace, a colour day brings a pair', async () => {
  const { kindsForDay } = await import('../src/sim/world.js');
  let houses = 0, works = 0;
  for (let d = 2; d <= 50; d++) {
    const k = kindsForDay(d);
    if (T.COLOUR_DAYS.includes(d)) { assert.equal(k[0].kind, 'pair'); continue; }
    assert.equal(k.length, 1, 'day ' + d);
    if (k[0].kind === 'work') works++; else houses++;
  }
  assert.equal(houses, 4 * works);
  assert.equal(kindsForDay(60).length, 2);
});

test('a colour only gets another workplace once it has houses to spare for it', async () => {
  const { runGame, loadMap: lm } = await import('../tools/sim.mjs');
  for (const seed of [1, 2, 3]) {
    const g = runGame({ map: lm('plain'), seed, days: 70, strategy: 'greedy', audit: false, opts: { noOver: true } }).game;
    for (const c of g.colours) {
      const h = g.houses.filter((x) => x.colour === c).length, w = g.works.filter((x) => x.colour === c).length;
      if (w >= 2) assert.ok(h >= T.HOUSES_PER_WORK * (w - 1) + T.WORK_START_HOUSES, `${c}: ${w} workplaces for ${h} houses (seed ${seed})`);
    }
  }
});
