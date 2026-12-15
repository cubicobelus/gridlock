import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, jams, workInfo, houseInfo, onTheWay, lossReason, step, act } from '../src/sim/game.js';
import { runGame, loadMap } from '../tools/sim.mjs';
import { blankMap, line } from './_util.mjs';

test('a full bot run ends with a reason and a spot to look at; jams show on the way', () => {
  let sawJam = false;
  const kinds = new Set();
  for (const [id, seed] of [['plain', 1], ['oldtown', 1], ['ridge', 1]]) {
    const r = runGame({ map: loadMap(id), seed, days: 80, strategy: 'greedy', audit: false });
    const g = r.game;
    assert.ok(g.over, id + ' run should end');
    const why = lossReason(g, g.over.workId);
    assert.ok(why.text.length > 20, 'reason text: ' + why.text);
    assert.ok(['unconnected', 'jam', 'slow', 'busy'].includes(why.kind)); kinds.add(why.kind);
    if (why.kind === 'jam' || why.kind === 'unconnected') assert.ok(why.spot, 'a jam or a missing road has a spot');
    if (why.spot) assert.ok(Number.isFinite(why.spot[0]) && Number.isFinite(why.spot[1]));
    for (const j of jams(g)) { assert.ok(j.level >= 0 && j.level <= 1); sawJam = true; }
    const info = workInfo(g, g.over.workId);
    assert.ok(info && info.houses.length > 0);
    if (why.kind !== 'unconnected') assert.ok(info.avg > 0 && info.ideal > 0);
  }
  assert.ok(sawJam, 'a lost run should have at least one jam on the map');
  assert.ok(kinds.size >= 2, 'different runs end for different reasons: ' + [...kinds]);
});

test('workplace info counts houses with no road to it; houses get no info card', () => {
  const g = createGame(blankMap(), 1, { noSpawn: true });
  const w = g.works[0], h = g.houses[0];
  assert.equal(workInfo(g, h.id), null);
  assert.equal(workInfo(g, w.id).unconnected, 1);
  line(g, [3, 2], [8, 2]);
  assert.equal(workInfo(g, w.id).unconnected, 0);
});

test('house info names the workplace it goes to and how its last trip went', () => {
  const g = createGame(blankMap(), 1, { noSpawn: true, noOver: true });
  const w = g.works[0], h = g.houses[0];
  assert.equal(houseInfo(g, w.id), null, 'a workplace is not a house');
  let fo = houseInfo(g, h.id);
  assert.equal(fo.road, false); assert.equal(fo.work, null); assert.equal(fo.where, 'home');
  line(g, [3, 2], [8, 2]);
  fo = houseInfo(g, h.id);
  assert.equal(fo.road, true); assert.equal(fo.work.id, w.id, 'before any trip: the workplace its roads reach'); assert.ok(fo.work.ok);
  g.started = true;
  let sawOut = false;
  for (let i = 0; i < 2000 && houseInfo(g, h.id).dur == null; i++) {
    if (g.offer) act(g, { type: 'pick', index: 0 });
    step(g);
    if (houseInfo(g, h.id).where === 'out') {
      sawOut = true;
      assert.equal(onTheWay(g).get(w.id), 1, 'its car counts as on the way to that workplace (one dot)');
      assert.equal(workInfo(g, w.id).way, 1);
    }
  }
  fo = houseInfo(g, h.id);
  assert.ok(sawOut, 'its car was seen on the way to work');
  assert.ok(fo.dur > 0 && fo.ideal > 0, 'last trip timed');
  assert.equal(fo.work.id, w.id);
  assert.equal(onTheWay(g).get(w.id) || 0, 0, 'arrived: no longer on the way');
});

test('insight lives in runtime data only: never saved, so it cannot change a run', () => {
  const g = runGame({ map: loadMap('plain'), seed: 3, days: 12, strategy: 'greedy', audit: false }).game;
  jams(g); workInfo(g, g.works[0].id);
  const saved = JSON.stringify(g);
  assert.ok(!/insight|blame/.test(saved));
});
