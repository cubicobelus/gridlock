import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, canAct } from '../src/sim/game.js';
import { RT } from '../src/sim/world.js';
import { moveFactor } from '../src/sim/roads.js';
import * as T from '../src/tuning.js';
import { blankMap, line, loadMap } from './_util.mjs';

const mk = (over) => createGame(blankMap(30, 20, over), 1);

test('a road link makes two lanes, one each way, and diagonals are 1.41 long', () => {
  const g = mk();
  assert.deepEqual(act(g, { type: 'road', from: [5, 5], to: [6, 5] }), { ok: true });
  assert.deepEqual(act(g, { type: 'road', from: [6, 5], to: [7, 6] }), { ok: true });
  const { edges } = RT(g).graph;
  assert.ok(edges.has('5,5>6,5') && edges.has('6,5>5,5'));
  assert.ok(edges.has('6,5>7,6') && edges.has('7,6>6,5'));
  assert.ok(Math.abs(edges.get('6,5>7,6').len - Math.SQRT2) < 1e-9);
  assert.equal(edges.get('5,5>6,5').len, 1);
  assert.equal(g.started, true);
});

test('roads cost one per newly roaded tile and erasing refunds in full', () => {
  const g = mk({ startRoad: 30 });
  assert.equal(g.inventory.road, 30);
  act(g, { type: 'road', from: [5, 5], to: [6, 5] });
  assert.equal(g.inventory.road, 28);
  act(g, { type: 'road', from: [6, 5], to: [7, 5] });
  assert.equal(g.inventory.road, 27);
  act(g, { type: 'road', from: [5, 5], to: [5, 6] });
  assert.equal(g.inventory.road, 26);
  act(g, { type: 'erase', tile: [6, 5] });
  assert.equal(g.inventory.road, 28); // [6,5] and the now lonely [7,5] come back
  assert.equal(g.links.length, 1);
  act(g, { type: 'erase', tile: [5, 5] });
  assert.equal(g.inventory.road, 30);
  assert.equal(g.links.length, 0);
});

test('rejections have short reasons', () => {
  const m = blankMap(30, 20);
  m.terrain[8] = '..........~~~~~..^^^^'.padEnd(30, '.');
  const g = createGame(m, 1);
  assert.equal(canAct(g, { type: 'road', from: [9, 8], to: [10, 8] }).reason, "Can't build here");
  assert.equal(canAct(g, { type: 'road', from: [17, 8], to: [18, 8] }).reason, "Can't build here");
  assert.equal(canAct(g, { type: 'road', from: [2, 2], to: [3, 2] }).reason, 'Building in the way');
  assert.equal(canAct(g, { type: 'road', from: [5, 5], to: [9, 5] }).ok, false);
  g.inventory.road = 1;
  assert.equal(canAct(g, { type: 'road', from: [5, 12], to: [6, 12] }).reason, 'No road left');
  assert.equal(canAct(g, { type: 'light', tile: [5, 5] }).ok, false);
  assert.equal(canAct(g, { type: 'bridge', path: [[1, 1], [2, 1], [3, 1]] }).ok, false);
});

test('merges off: no two roads may leave a tile 45 degrees apart', { skip: T.MERGES }, () => {
  const g = mk();
  line(g, [3, 5], [9, 5]);
  assert.equal(canAct(g, { type: 'road', from: [6, 5], to: [5, 4] }).reason, 'Too sharp a turn');
  assert.equal(canAct(g, { type: 'road', from: [6, 5], to: [7, 6] }).reason, 'Too sharp a turn');
  assert.equal(canAct(g, { type: 'road', from: [6, 5], to: [6, 6] }).ok, true); // 90 degrees is fine
});

test('any road ends can be joined: the 2x2 with a crossing diagonal (Ethan, 2026-11-22)', { skip: !(T.MERGES && T.MERGE_ANY) }, () => {
  const g = mk();
  // top-left road ends at (10,10) coming from the north-west; bottom-right road
  // starts at (11,11) going south-east; a short diagonal runs (10,11)-(11,10)
  act(g, { type: 'road', from: [8, 8], to: [9, 9] }); act(g, { type: 'road', from: [9, 9], to: [10, 10] });
  act(g, { type: 'road', from: [11, 11], to: [12, 12] }); act(g, { type: 'road', from: [12, 12], to: [13, 13] });
  act(g, { type: 'road', from: [10, 11], to: [11, 10] });
  assert.equal(canAct(g, { type: 'road', from: [10, 10], to: [11, 11] }).reason, 'Roads would cross');
  assert.deepEqual(act(g, { type: 'road', from: [10, 10], to: [11, 10] }), { ok: true }); // top-left to top-right
  assert.deepEqual(act(g, { type: 'road', from: [11, 10], to: [11, 11] }), { ok: true }); // top-right to bottom-right
  assert.deepEqual(act(g, { type: 'road', from: [10, 10], to: [10, 11] }), { ok: true }); // and the other side
});

test('a bare hairpin corner is refused; a slant joining a straight road is not', { skip: !T.MERGES || T.MERGE_ANY }, () => {
  const g = mk();
  act(g, { type: 'road', from: [5, 5], to: [6, 5] }); // east, (5,5) is a road end
  assert.equal(canAct(g, { type: 'road', from: [5, 5], to: [6, 4] }).reason, 'Too sharp a turn');
  assert.equal(canAct(g, { type: 'road', from: [5, 5], to: [6, 6] }).reason, 'Too sharp a turn');
  assert.equal(canAct(g, { type: 'road', from: [5, 5], to: [5, 6] }).ok, true); // 90 degrees is fine
  // once the road runs straight on through (5,5), the slant may join it
  act(g, { type: 'road', from: [4, 5], to: [5, 5] });
  assert.equal(canAct(g, { type: 'road', from: [5, 5], to: [6, 4] }).ok, true);
  // and a straight road may be drawn through the end of a slant
  const g2 = mk();
  act(g2, { type: 'road', from: [10, 10], to: [11, 9] }); // slant ending at (10,10)
  assert.equal(canAct(g2, { type: 'road', from: [10, 10], to: [11, 10] }).reason, 'Too sharp a turn'); // E is 45 from the slant
  act(g2, { type: 'road', from: [10, 10], to: [9, 10] }); // W: a gentle bend
  assert.equal(canAct(g2, { type: 'road', from: [10, 10], to: [11, 10] }).ok, true); // now E makes W-E straight through
  assert.equal(canAct(g2, { type: 'road', from: [10, 10], to: [10, 9] }).reason, 'Too sharp a turn'); // N: 45 from the slant, no N-S road
});

test('merges: a slanted road may join a straight one 45 degrees apart', { skip: !T.MERGES }, () => {
  const g = mk();
  line(g, [3, 5], [9, 5]); // straight east-west road
  assert.deepEqual(act(g, { type: 'road', from: [6, 5], to: [5, 4] }), { ok: true }); // slant joins at (6,5)
  assert.deepEqual(act(g, { type: 'road', from: [6, 5], to: [7, 6] }), { ok: true }); // and the other side
  const { nodes, edges } = RT(g).graph;
  const n = nodes.get('6,5');
  assert.ok(n.mp && n.mp.length >= 2, 'merge node marked');
  // the crossing lanes stop further back and release later, but still fit a one-tile road
  const stopped = [...edges.values()].filter((e) => e.stopTo);
  assert.ok(stopped.length >= 2, 'stop lines moved');
  for (const e of stopped) assert.ok(e.stopTo > T.STOP_D && e.stopTo <= e.len - 0.05 + 1e-9 && (e.len - e.stopTo >= T.STOP_D || e.chain), e.id + ' stop ' + e.stopTo);
});

test('a diagonal may not cut between two blocked tiles or cross another diagonal', () => {
  const m = blankMap(30, 20);
  m.terrain[10] = '.........~'.padEnd(30, '.');
  m.terrain[11] = '..........~'.padEnd(30, '.');
  const g = createGame(m, 1);
  // diagonal (9,11) -> (10,10): corner tiles (10,11) water and (9,10) water
  assert.equal(canAct(g, { type: 'road', from: [9, 11], to: [10, 10] }).ok, false);
  act(g, { type: 'road', from: [5, 5], to: [6, 6] });
  assert.equal(canAct(g, { type: 'road', from: [6, 5], to: [5, 6] }).reason, 'Roads would cross');
});

test('turn speeds: straight 100%, 45 degrees 85%, 90 degrees 30%', () => {
  const node = { round: false };
  assert.equal(moveFactor(node, 2, 2), 1);
  assert.equal(moveFactor(node, 2, 3), 0.85);
  assert.equal(moveFactor(node, 2, 1), 0.85);
  assert.equal(moveFactor(node, 2, 4), 0.3);
  assert.deepEqual(T.TURN_FACTOR, [1, 0.85, 0.3]);
  assert.equal(T.V_ROAD, 1.8);
  assert.equal(T.V_HIGHWAY, 2 * T.V_ROAD);
});

test('lights and roundabouts need a crossing; the 3x3 of a roundabout must be free', () => {
  const g = mk();
  g.inventory.light = 1; g.inventory.roundabout = 1;
  line(g, [10, 10], [14, 10]);
  line(g, [12, 8], [12, 12]);
  assert.equal(canAct(g, { type: 'light', tile: [11, 10] }).reason, 'Needs a crossing of 3 roads');
  assert.deepEqual(act(g, { type: 'light', tile: [12, 10] }), { ok: true });
  assert.equal(g.lights.length, 1);
  assert.equal(g.inventory.light, 0);
  assert.equal(canAct(g, { type: 'roundabout', tile: [12, 10] }).ok, false); // a light is there
  act(g, { type: 'erase', tile: [12, 10] });
  assert.equal(g.inventory.light, 1);
  assert.equal(g.lights.length, 0);
  assert.deepEqual(act(g, { type: 'roundabout', tile: [12, 10] }), { ok: false, reason: 'Needs a crossing of 3 roads' }); // erase took the crossing
});

test('bridge: needs water, uses a bridge not road, is one thing to erase', () => {
  const m = blankMap(30, 20);
  for (let y = 0; y < 20; y++) m.terrain[y] = '.............~~~'.padEnd(30, '.');
  const g = createGame(m, 1);
  g.inventory.bridge = 1;
  const path = [[12, 10], [13, 10], [14, 10], [15, 10], [16, 10]];
  assert.equal(canAct(g, { type: 'bridge', path: [[11, 10], [12, 10], [13, 10]] }).ok, false);
  const roadBefore = g.inventory.road;
  assert.deepEqual(act(g, { type: 'bridge', path }), { ok: true });
  assert.equal(g.inventory.road, roadBefore);
  assert.equal(g.inventory.bridge, 0);
  assert.equal(g.links.filter((l) => l.kind === 'bridge').length, 4);
  assert.equal(canAct(g, { type: 'bridge', path: path.map(([x, y]) => [x, y + 1]) }).reason, 'No bridge left');
  act(g, { type: 'erase', tile: [14, 10] });
  assert.equal(g.links.length, 0);
  assert.equal(g.inventory.bridge, 1);
  // 5 water tiles is too wide
  const m2 = blankMap(30, 20);
  for (let y = 0; y < 20; y++) m2.terrain[y] = '.............~~~~~'.padEnd(30, '.');
  const g2 = createGame(m2, 1);
  g2.inventory.bridge = 1;
  assert.equal(canAct(g2, { type: 'bridge', path: [[12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [17, 10], [18, 10]] }).ok, false);
});

test('tunnel and highway are separate layers that join the road only at their ends', () => {
  const m = blankMap(30, 20);
  for (let y = 0; y < 20; y++) m.terrain[y] = '..........^^^^^^'.padEnd(30, '.');
  const g = createGame(m, 1);
  g.inventory.tunnel = 1; g.inventory.highway = 1;
  assert.equal(canAct(g, { type: 'tunnel', a: [9, 10], b: [18, 10] }).ok, false); // grass in the way
  line(g, [6, 10], [9, 10]); line(g, [16, 10], [20, 10]);
  assert.deepEqual(act(g, { type: 'tunnel', a: [9, 10], b: [16, 10] }), { ok: true });
  const { edges, nodes } = RT(g).graph;
  const tn = [...nodes.values()].filter((n) => n.layer === 'tunnel');
  assert.equal(tn.length, 2);
  const joins = [...edges.values()].filter((e) => e.kind === 'ramp');
  assert.equal(joins.length, 4); // up and down at each mouth
  for (const e of joins) assert.ok(['9,10', '16,10'].includes(e.from) || ['9,10', '16,10'].includes(e.to));
  // the surface road between 9,10 and 17,10 does not exist, only the tunnel links them
  assert.equal(g.links.some((l) => l.a[0] === 9 && l.b[0] === 10), false);
  // highway
  line(g, [3, 3], [3, 5]); line(g, [3, 3], [8, 3]);
  assert.equal(canAct(g, { type: 'highway', a: [3, 3], b: [5, 3] }).reason, 'Highway too short');
  assert.deepEqual(act(g, { type: 'highway', a: [8, 3], b: [8, 15] }), { ok: true });
  const hw = [...RT(g).graph.edges.values()].filter((e) => e.kind === 'main' && e.layer === 'highway');
  assert.equal(hw.length, 2);
  assert.equal(hw[0].vmax, T.V_HIGHWAY);
  assert.equal(hw[0].lanes, 2);
  act(g, { type: 'erase', tile: [8, 15] });
  assert.equal(g.highways.length, 0);
  assert.equal(g.inventory.highway, 1);
});

test('the five maps load, are valid and start buildings are 6 to 10 tiles apart', () => {
  for (const id of ['plain', 'oldtown', 'river', 'ridge', 'sprawl']) {
    const m = loadMap(id);
    const g = createGame(m, 1);
    assert.equal(g.map.terrain.length, m.size[1]);
    const h = g.houses[0], w = g.works[0];
    const d = Math.hypot(h.x + 0.5 - (w.x + 1), h.y + 0.5 - (w.y + 1));
    assert.ok(d >= 6 && d <= 10, id + ' distance ' + d);
    assert.equal(h.colour, 'amber');
    assert.equal(g.inventory.road, m.startRoad);
  }
  assert.equal(loadMap('oldtown').startRoad, 38);
  assert.equal(loadMap('sprawl').startRoad, 80);
  assert.deepEqual(loadMap('plain').size, [40, 24]);
  assert.deepEqual(loadMap('sprawl').size, [64, 36]);
});

test('highways run at any angle, 4 to 20 tiles', () => {
  const g = createGame(blankMap(40, 30), 1, { noSpawn: true, inventory: { road: 999, highway: 5 } });
  assert.equal(canAct(g, { type: 'highway', a: [3, 3], b: [15, 8] }).ok, true);
  assert.equal(canAct(g, { type: 'highway', a: [3, 20], b: [16, 27] }).ok, true);
  assert.equal(canAct(g, { type: 'highway', a: [2, 2], b: [24, 10] }).reason, 'Highway too long');
  assert.ok(act(g, { type: 'highway', a: [3, 3], b: [15, 8] }).ok);
});

test('a roundabout gives back the road tiles under its 3x3, once', () => {
  const g = createGame(blankMap(30, 20), 1, { noSpawn: true, inventory: { road: 100, roundabout: 2 } });
  line(g, [10, 5], [10, 13]); line(g, [6, 9], [14, 9]);
  const before = g.inventory.road;
  assert.ok(act(g, { type: 'roundabout', tile: [10, 9] }).ok);
  assert.equal(g.inventory.road, before + 5); // the centre and the four arm tiles next to it
  // erasing everything afterwards refunds only the tiles that were still paid
  for (let y = 5; y <= 13; y++) act(g, { type: 'erase', tile: [10, y] });
  for (let x = 6; x <= 14; x++) act(g, { type: 'erase', tile: [x, 9] });
  assert.equal(g.inventory.road, 100);
});

test('roads may leave a highway ramp in any direction not under its deck (true angle)', () => {
  const g = createGame(blankMap(40, 30), 1, { noSpawn: true, inventory: { road: 999, highway: 5 } });
  assert.ok(act(g, { type: 'highway', a: [10, 10], b: [22, 15] }).ok); // about 23 degrees below east
  for (const to of [[9, 10], [9, 9], [10, 9], [11, 9], [10, 11], [9, 11]]) assert.equal(canAct(g, { type: 'road', from: [10, 10], to }).ok, true, 'to ' + to);
  for (const to of [[11, 10], [11, 11]]) assert.equal(canAct(g, { type: 'road', from: [10, 10], to }).reason, 'Too close to a ramp');
});

test('undo (unplace) takes back just the tool: light, roundabout (and its road refund), highway', () => {
  const g = createGame(blankMap(30, 20), 1, { noSpawn: true, inventory: { road: 100, light: 1, roundabout: 1, highway: 1 } });
  line(g, [10, 5], [10, 13]); line(g, [6, 9], [14, 9]);
  const links = g.links.length, road = g.inventory.road;
  assert.ok(act(g, { type: 'light', tile: [10, 9] }).ok);
  assert.ok(act(g, { type: 'unplace', what: 'light', tile: [10, 9] }).ok);
  assert.equal(g.lights.length, 0); assert.equal(g.inventory.light, 1); assert.equal(g.links.length, links);
  assert.ok(act(g, { type: 'roundabout', tile: [10, 9] }).ok);
  assert.equal(g.inventory.road, road + 5);
  assert.ok(act(g, { type: 'unplace', what: 'roundabout', tile: [10, 9] }).ok);
  assert.equal(g.inventory.road, road); assert.equal(g.inventory.roundabout, 1); assert.equal(g.links.length, links);
  assert.ok(act(g, { type: 'highway', a: [3, 15], b: [20, 17] }).ok);
  const id = g.highways[0].id;
  assert.ok(act(g, { type: 'unplace', what: 'highway', id }).ok);
  assert.equal(g.highways.length, 0); assert.equal(g.inventory.highway, 1);
  assert.equal(act(g, { type: 'unplace', what: 'highway', id }).ok, false);
});

test('B-3: a bridge may not run along a tunnel from the same tile, and the same move clashes across two lanes', async () => {
  const m = blankMap(30, 20);
  for (let y = 0; y < 20; y++) m.terrain[y] = '.............~~~'.padEnd(30, '.');
  const g = createGame(m, 1);
  g.inventory.bridge = 1; g.inventory.tunnel = 1;
  assert.deepEqual(act(g, { type: 'tunnel', a: [12, 10], b: [16, 10] }), { ok: true });
  assert.equal(canAct(g, { type: 'bridge', path: [[12, 10], [13, 10], [14, 10], [15, 10], [16, 10]] }).reason, 'Too close to a ramp');
  assert.equal(canAct(g, { type: 'bridge', path: [[12, 12], [13, 12], [14, 12], [15, 12], [16, 12]] }).ok, true);
  const { conflicts } = await import('../src/sim/roads.js');
  const node = { round: false, mp: null };
  const mv = 2 * 9 + 2;
  assert.equal(conflicts(node, mv, mv, true), false, 'one lane: the second car just follows');
  assert.equal(conflicts(node, mv, mv, false), true, 'side by side: they would meet');
});
