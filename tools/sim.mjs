// Headless run with a built-in auto-player.
//   node tools/sim.mjs --map plain --seed 1 --days 60 --strategy greedy
//   node tools/sim.mjs --stress            (600 cars, 4 hours of game time)
// The auto-player only uses act(), like a person would.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGame, step, act, canAct } from '../src/sim/game.js';
import { RT, DIRS, dirIdx, tkey, doorTile, addBuilding, isLand, terr, buildingAt } from '../src/sim/world.js';
import { auditCars } from '../src/sim/traffic.js';
import { maskAt, hasLink, hasRoad, validateLink } from '../src/sim/roads.js';
import * as T from '../src/tuning.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STRATEGIES = ['greedy', 'cautious', 'highway-heavy', 'no-tools'];

export function loadMap(id) {
  return JSON.parse(fs.readFileSync(path.join(HERE, '..', 'maps', id + '.json'), 'utf8'));
}

// ---------- small binary heap ----------
class Heap {
  constructor() { this.a = []; }
  push(k, v) {
    const a = this.a; a.push([k, v]); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] > a[i][0]) { [a[p], a[i]] = [a[i], a[p]]; i = p; } else break; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

const adiff = (i, j) => { const d = Math.abs(i - j); return Math.min(d, 8 - d); };

// Shortest valid road path from the start tiles to any goal tile. Returns steps or null.
function planPath(game, starts, goal, opts = {}) {
  const { w, h } = game.map;
  const idx = (x, y) => y * w + x;
  const dist = new Float64Array(w * h).fill(Infinity);
  const par = new Int32Array(w * h).fill(-1);
  const how = new Array(w * h).fill(null);
  const din = new Int8Array(w * h).fill(-1);
  const heap = new Heap();
  for (const [x, y] of starts) {
    if (!isLand(terr(game, x, y)) || buildingAt(game, x, y)) continue;
    const c = hasRoad(game, x, y) ? 0 : 1;
    const i = idx(x, y);
    if (c < dist[i]) { dist[i] = c; heap.push(c, i); }
  }
  const tools = game.inventory;
  let pops = 0;
  while (heap.size) {
    const [c, i] = heap.pop();
    if (c > dist[i]) continue;
    if (++pops > 40000) break;
    const x = i % w, y = (i / w) | 0;
    if (goal.has(i)) {
      const steps = [];
      for (let k = i; par[k] >= 0; k = par[k]) steps.push(how[k]);
      steps.reverse();
      return { steps, cost: c, end: [x, y], start: starts.find(([sx, sy]) => idx(sx, sy) === (function f(k) { while (par[k] >= 0) k = par[k]; return k; })(i)) };
    }
    for (let d = 0; d < 8; d++) {
      const [dx, dy] = DIRS[d];
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = idx(nx, ny);
      const ch = terr(game, nx, ny);
      if (isLand(ch)) {
        if (din[i] >= 0 && adiff(d, (din[i] + 4) % 8) === 1 && !hasLink(game, x, y, nx, ny)) continue;
        let step = 0.002;
        if (hasLink(game, x, y, nx, ny)) step = 0.001;
        else {
          const v = validateLink(game, x, y, nx, ny);
          if (!v.ok) continue;
          step = (hasRoad(game, nx, ny) ? 0 : 1) + 0.01 + (dx && dy ? 0.015 : 0);
        }
        if (din[i] >= 0 && din[i] !== d) step += 0.02 * adiff(din[i], d);
        const nc = c + step;
        if (nc < dist[j]) { dist[j] = nc; par[j] = i; how[j] = { type: 'road', from: [x, y], to: [nx, ny] }; din[j] = d; heap.push(nc, j); }
      } else if (ch === '~' || ch === '^') {
        // bridge or tunnel hop
        const run = [];
        let cx = nx, cy = ny, onlyWater = true;
        while (run.length <= 7 && !isLand(terr(game, cx, cy)) && terr(game, cx, cy) !== '#') {
          if (terr(game, cx, cy) !== '~') onlyWater = false;
          run.push([cx, cy]); cx += dx; cy += dy;
        }
        if (!isLand(terr(game, cx, cy)) || !run.length) continue;
        let action = null, cost = 0;
        if (onlyWater && run.length <= T.BRIDGE_MAX_WATER && tools.bridge > 0) {
          action = { type: 'bridge', path: [[x, y], ...run, [cx, cy]] }; cost = 0.4;
        } else if (run.length <= T.TUNNEL_MAX && tools.tunnel > 0) {
          action = { type: 'tunnel', a: [x, y], b: [cx, cy] }; cost = 0.6;
        }
        if (!action || !canAct(game, action).ok) continue;
        const k = idx(cx, cy);
        const nc = c + cost + (hasRoad(game, cx, cy) ? 0 : 1) + 0.01 * run.length;
        if (nc < dist[k]) { dist[k] = nc; par[k] = i; how[k] = action; din[k] = d; heap.push(nc, k); }
      }
    }
  }
  return null;
}

function execPath(game, plan) {
  let built = 0;
  for (const st of plan.steps) {
    if (st.type === 'tunnel') {
      // a tunnel joins at its mouths: lay a road tile pair so the mouths are on the network
      const r = act(game, st);
      if (!r.ok) return built;
      built++;
      continue;
    }
    const r = act(game, st);
    if (!r.ok && r.reason !== 'Already a road') return built;
    built++;
  }
  return built;
}

// ---------- the player ----------
function compOf(game, key) {
  const g = RT(game).graph;
  return g.comp.get(key);
}
function tilesOfComp(game, comp) {
  const g = RT(game).graph, out = [];
  for (const n of g.nodes.values()) if (n.layer === 'surface' && g.comp.get(n.key) === comp) out.push([n.x, n.y]);
  return out;
}
function doorKey(b) { const [x, y] = doorTile(b); return tkey(x, y); }

const PRIORITY = {
  greedy: ['bridge', 'tunnel', 'highway', 'roundabout', 'light', 'sign', 'road'],
  cautious: ['light', 'roundabout', 'sign', 'bridge', 'tunnel', 'highway', 'road'],
  'highway-heavy': ['highway', 'bridge', 'tunnel', 'road', 'roundabout', 'light'],
  'no-tools': [],
};

export function makePlayer(strategy) {
  return { strategy, lastTry: new Map(), highwayTry: 0, fails: 0 };
}

function pickCard(game, pl) {
  const offer = game.offer;
  const s = pl.strategy;
  let best = 0, bestV = -Infinity;
  const needRoad = game.inventory.road < (s === 'cautious' ? 25 : 18);
  offer.forEach((c, i) => {
    let v;
    if (s === 'no-tools') v = c.road + (c.downside ? 0.5 : 0);
    else {
      const pr = PRIORITY[s];
      const tools = c.tools || [c.tool];
      let rank = Math.min(...tools.map((t) => { const k = pr.indexOf(t); return k < 0 ? 9 : k; }));
      v = 100 - rank * 10 + c.road * 0.1;
      if (needRoad) v += c.road * 2;
      if (c.downside) v -= s === 'cautious' ? 80 : (c.kind === 'A' && needRoad ? 20 : 8);
      if (c.tool === 'bridge' && !game.map.terrain.some((r) => r.includes('~'))) v -= 100;
    }
    if (v > bestV) { bestV = v; best = i; }
  });
  act(game, { type: 'pick', index: best });
}

// Free road by erasing dead-end tiles nobody drives to (what a careful player does).
function reclaim(game, need) {
  let freed = 0;
  const doors = new Set();
  for (const b of [...game.houses, ...game.works]) { const [x, y] = doorTile(b); doors.add(x + ',' + y); }
  for (const t of [...game.tunnels, ...game.highways]) { doors.add(t.a.join(',')); doors.add(t.b.join(',')); }
  for (const b of game.bridges) { doors.add(b.path[0].join(',')); doors.add(b.path[b.path.length - 1].join(',')); }
  for (const l of game.lights) doors.add(l.x + ',' + l.y);
  for (let guard = 0; guard < 200 && game.inventory.road < need; guard++) {
    let leaf = null;
    const seen = new Set();
    for (const l of game.links) for (const p of [l.a, l.b]) {
      const k = p.join(',');
      if (seen.has(k)) continue; seen.add(k);
      if (doors.has(k)) continue;
      let m = maskAt(game, p[0], p[1]), n = 0;
      while (m) { n += m & 1; m >>= 1; }
      if (n === 1 && !leaf) leaf = p;
    }
    if (!leaf) break;
    if (!act(game, { type: 'erase', tile: leaf }).ok) break;
    freed++;
  }
  return freed;
}

function connectBuildings(game, pl) {
  const rt = RT(game), g = rt.graph, step = game.time.step;
  for (const h of game.houses) {
    const dk = doorKey(h);
    const key = 'h' + h.id;
    if ((pl.lastTry.get(key) || -1e9) + 100 > step) continue;
    const hc = g.comp.get(dk);
    const works = (rt.worksByColour.get(h.colour) || []);
    if (hc !== undefined && works.some((w) => g.comp.get(doorKey(w)) === hc)) continue;
    pl.lastTry.set(key, step);
    const [hx, hy] = doorTile(h);
    const sorted = works.slice().sort((a, b) => Math.hypot(a.x - h.x, a.y - h.y) - Math.hypot(b.x - h.x, b.y - h.y));
    let done = false;
    for (const w of sorted.slice(0, 3)) {
      const wk = doorKey(w), wc = g.comp.get(wk);
      const goal = new Set();
      const w2 = game.map.w;
      const [wx, wy] = doorTile(w);
      goal.add(wy * w2 + wx);
      if (wc !== undefined) for (const [x, y] of tilesOfComp(game, wc)) goal.add(y * w2 + x);
      const plan = planPath(game, [[hx, hy]], goal);
      if (!plan) continue;
      if (plan.cost > game.inventory.road + 0.5 + plan.steps.filter((s) => s.type !== 'road').length) { reclaim(game, Math.ceil(plan.cost)); continue; }
      execPath(game, plan);
      done = true;
      break;
    }
    if (!done && pl.strategy !== 'no-tools' && game.inventory.highway > 0) highwayTo(game, pl, hx, hy, sorted[0]);
  }
  for (const w of game.works) {
    const [wx, wy] = doorTile(w);
    const key = 'w' + w.id;
    if ((pl.lastTry.get(key) || -1e9) + 100 > step) continue;
    const wc = g.comp.get(doorKey(w));
    const houses = (rt.housesByColour.get(w.colour) || []);
    if (wc !== undefined && houses.some((h) => g.comp.get(doorKey(h)) === wc)) continue;
    pl.lastTry.set(key, step);
    let done2 = false;
    const sorted = houses.slice().sort((a, b) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y));
    for (const h of sorted.slice(0, 3)) {
      const hk = doorKey(h), hc = g.comp.get(hk);
      const goal = new Set();
      const [hx, hy] = doorTile(h);
      goal.add(hy * game.map.w + hx);
      if (hc !== undefined) for (const [x, y] of tilesOfComp(game, hc)) goal.add(y * game.map.w + x);
      const plan = planPath(game, [[wx, wy]], goal);
      if (!plan) continue;
      if (plan.cost > game.inventory.road + 0.5 + plan.steps.filter((s) => s.type !== 'road').length) { reclaim(game, Math.ceil(plan.cost)); continue; }
      execPath(game, plan);
      done2 = true;
      break;
    }
    if (!done2 && pl.strategy !== 'no-tools' && game.inventory.highway > 0 && sorted[0]) highwayTo(game, pl, wx, wy, sorted[0]);
  }
}

// a highway ramp only joins a tile that holds road
function ensureRoad(game, x, y) {
  if (hasRoad(game, x, y)) return;
  for (let d = 0; d < 8; d++) {
    const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
    if (validateLink(game, x, y, nx, ny).ok && act(game, { type: 'road', from: [x, y], to: [nx, ny] }).ok) return;
  }
}

// connect a tile far away to the target's network with a highway plus short roads at both ends
function highwayTo(game, pl, tx, ty, target) {
  if (!target) return;
  const g = RT(game).graph;
  const [gx, gy] = doorTile(target);
  const wc = g.comp.get(doorKey(target));
  const R = 6;
  const near = (cx, cy, r, free) => {
    const out = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx, y = cy + dy;
      if (!isLand(terr(game, x, y)) || buildingAt(game, x, y)) continue;
      if (free && hasRoad(game, x, y)) continue;
      out.push([x, y]);
    }
    return out;
  };
  const src = near(tx, ty, R, true);
  const tgt = wc !== undefined ? tilesOfComp(game, wc).filter(([x, y]) => !buildingAt(game, x, y)) : near(gx, gy, R, true);
  const cands = [];
  for (const [px, py] of tgt) {
    const pc = wc !== undefined ? 0 : Math.hypot(px - gx, py - gy) * 1.4;
    for (const [qx, qy] of src) {
      const dx = qx - px, dy = qy - py;
      if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) continue;
      const n = Math.max(Math.abs(dx), Math.abs(dy));
      if (n < T.HIGHWAY_MIN || n > T.HIGHWAY_MAX) continue;
      const cost = pc + Math.hypot(qx - tx, qy - ty) * 1.4;
      cands.push({ cost, a: [px, py], b: [qx, qy] });
    }
  }
  cands.sort((x, y) => x.cost - y.cost);
  const w = game.map.w;
  let tries = 0;
  for (const c of cands.slice(0, 300)) {
    if (c.cost > game.inventory.road || tries >= 6) break;
    if (!canAct(game, { type: 'highway', a: c.a, b: c.b }).ok) continue;
    tries++;
    act(game, { type: 'highway', a: c.a, b: c.b });
    const plan = planPath(game, [[tx, ty]], new Set([c.b[1] * w + c.b[0]]));
    if (plan) execPath(game, plan);
    ensureRoad(game, c.b[0], c.b[1]);
    const cg = RT(game).graph.comp;
    let okAll = cg.get(tkey(tx, ty)) !== undefined && cg.get(tkey(tx, ty)) === cg.get(tkey(c.b[0], c.b[1]));
    if (okAll && wc === undefined) {
      const p2 = planPath(game, [[gx, gy]], new Set([c.a[1] * w + c.a[0]]));
      if (p2) execPath(game, p2);
      ensureRoad(game, c.a[0], c.a[1]);
      const cg2 = RT(game).graph.comp;
      okAll = cg2.get(tkey(gx, gy)) !== undefined && cg2.get(tkey(gx, gy)) === cg2.get(tkey(c.a[0], c.a[1]));
    }
    if (process.env.DBG) console.log('try', JSON.stringify(c), okAll, hasRoad(game,c.b[0],c.b[1]), plan&&plan.steps.length);
    if (okAll) return;
    act(game, { type: 'erase', tile: c.b });
  }
}

function shortcutHighway(game, pl) {
  // use a spare highway on the pair of road tiles whose road distance is much longer than the line
  const g = RT(game).graph;
  const w = game.map.w;
  const tiles = [];
  for (const n of g.nodes.values()) if (n.layer === 'surface' && !buildingAt(game, n.x, n.y)) tiles.push([n.x, n.y, n.key]);
  if (tiles.length < 8) return;
  let best = null;
  const cand = tiles.length > 120 ? tiles.filter((_, i) => i % Math.ceil(tiles.length / 120) === 0) : tiles;
  const set = new Map(tiles.map((t) => [t[0] + ',' + t[1], t]));
  for (const [px, py, pk] of cand) {
    // hop distance over roads
    const dist = new Map([[pk, 0]]);
    const q = [pk];
    for (let qi = 0; qi < q.length; qi++) {
      const n = g.nodes.get(q[qi]);
      for (const e of n.out) if (e.layer === 'surface' && !dist.has(e.to)) { dist.set(e.to, dist.get(q[qi]) + e.len); q.push(e.to); }
    }
    for (let d = 0; d < 8; d++) {
      const [dx, dy] = DIRS[d];
      for (let n = T.HIGHWAY_MIN; n <= T.HIGHWAY_MAX; n++) {
        const t = set.get((px + dx * n) + ',' + (py + dy * n));
        if (!t) continue;
        const nd = dist.get(t[2]);
        if (nd === undefined) continue;
        const len = n * Math.hypot(dx, dy);
        const gain = nd - len * 0.6;
        if (gain > 14 && (!best || gain > best.gain)) best = { gain, a: [px, py], b: [t[0], t[1]] };
      }
    }
  }
  void w;
  if (best) act(game, { type: 'highway', a: best.a, b: best.b });
}

function crossingTools(game, pl) {
  const inv = game.inventory;
  if (!inv.light && !inv.roundabout && !inv.sign) return;
  const rt = RT(game), g = rt.graph;
  const thr = pl.strategy === 'cautious' ? 0.9 : 0.25;
  const list = [];
  for (const n of g.nodes.values()) {
    if (n.layer !== 'surface' || n.in.length < 3 || n.light || n.round || n.sign) continue;
    let sc = 0;
    for (const e of n.in) sc += game.waitSnap[e.id] || game.edgeWait[e.id] || 0;
    if (sc >= thr) list.push([sc, n]);
  }
  list.sort((a, b) => b[0] - a[0] || a[1].key.localeCompare(b[1].key));
  for (const [, n] of list) {
    const tile = [n.x, n.y];
    if (inv.roundabout > 0 && canAct(game, { type: 'roundabout', tile }).ok) { act(game, { type: 'roundabout', tile }); continue; }
    if (inv.light > 0) { act(game, { type: 'light', tile }); continue; }
    // a priority sign along the busier road line
    if (inv.sign > 0) {
      const w = [0, 0, 0, 0];
      for (const e of n.in) w[e.di % 4] += (game.waitSnap[e.id] || game.edgeWait[e.id] || 0) + 0.01;
      const line = w.indexOf(Math.max(...w));
      if (!act(game, { type: 'sign', tile, line }).ok) act(game, { type: 'sign', tile });
    }
    if (!inv.light && !inv.roundabout && !inv.sign) break;
  }
}

export function playTick(game, pl) {
  if (game.offer) { pickCard(game, pl); }
  if (game.offer) return;
  connectBuildings(game, pl);
  if (pl.strategy !== 'no-tools') {
    crossingTools(game, pl);
    if (game.inventory.highway > 0 && game.time.step % 100 === 0) shortcutHighway(game, pl);
  }
}

// ---------- one run ----------
export function runGame({ map, seed, days = 60, strategy = 'greedy', audit = true, opts = {}, player = null }) {
  const game = createGame(map, seed, opts);
  const pl = player || makePlayer(strategy);
  const res = { overlaps: 0, nan: 0, maxIdle: 0, maxCars: 0, steps: 0 };
  const last = days * T.STEPS_PER_DAY;
  playTick(game, pl);
  while (!game.over && game.time.day <= days) {
    if (game.offer) playTick(game, pl);
    step(game);
    res.steps++;
    if (game.time.step % 20 === 0) playTick(game, pl);
    if (game.cars.length > res.maxCars) res.maxCars = game.cars.length;
    if (audit && game.time.step % 4 === 0) {
      const a = auditCars(game);
      res.overlaps += a.overlaps; res.nan += a.nan;
      if (a.maxIdle > res.maxIdle) res.maxIdle = a.maxIdle;
    }
    if (!game.started && game.time.step === 0) {
      // the clock only runs after the first road; the player acts first
      playTick(game, pl);
      if (!game.started) break;
    }
    if (game.time.step >= last + T.STEPS_PER_DAY) break;
  }
  res.game = game;
  res.days = game.over ? game.over.day : Math.min(days, game.time.day);
  res.score = game.score; res.trips = game.trips;
  res.maxIdle = Math.max(res.maxIdle, game.stats.maxIdle);
  return res;
}

// ---------- stress scenario ----------
export function stressMap() {
  const w = 80, h = 48;
  const terrain = Array.from({ length: h }, () => '.'.repeat(w));
  return {
    id: 'stress', name: 'Stress', blurb: '', size: [w, h], terrain, mainTool: 'light', startRoad: 99999,
    start: { house: { x: 3, y: 1, door: [0, 1] }, work: { x: 8, y: 1, door: [0, 1] } },
    zones: [], triggers: [],
  };
}

export function buildStress(seed = 1, targetHouses = 600) {
  const game = createGame(stressMap(), seed, { noOver: true, noSpawn: true, flood: true, inventory: { road: 99999, light: 99, roundabout: 99, bridge: 0, tunnel: 0, highway: 0 } });
  const rows = [3, 9, 15, 21, 27, 33, 39, 45];
  const cols = [1, 27, 53, 78];
  const link = (a, b) => { const r = act(game, { type: 'road', from: a, to: b }); if (!r.ok && r.reason !== 'Already a road') throw new Error('stress road ' + r.reason + ' ' + a + b); };
  for (const y of rows) for (let x = 1; x < 78; x++) link([x, y], [x + 1, y]);
  for (const x of cols) for (let y = rows[0]; y < rows[rows.length - 1]; y++) link([x, y], [x, y + 1]);
  // buildings on both sides of every road row (skipping the connector columns)
  let nh = 0, nw = 0;
  const skip = (x) => cols.some((c) => Math.abs(c - x) <= 1);
  for (const y of rows) {
    for (const side of [-1, 1]) {
      let x = 2;
      while (x < 78 && nh < targetHouses) {
        if (skip(x) || skip(x + 1)) { x++; continue; }
        const ry = side < 0 ? y - 2 : y + 1;
        const wy = side < 0 ? y - 1 : y + 1;
        if (ry < 0 || ry + 1 >= 48) break;
        const colour = ['amber', 'cyan', 'pink', 'lime', 'violet'][(x >> 3) % 5];
        const isWork = x % 9 === 4;
        if (isWork) {
          if (!buildingAt(game, x, ry) && !buildingAt(game, x + 1, ry + 1) && !buildingAt(game, x, wy)) {
            const b = addBuilding(game, 'work', colour, x, ry, side < 0 ? [0, 1] : [0, -1], 0);
            nw++; void b;
          }
          x += 2;
        } else {
          if (!buildingAt(game, x, wy)) { addBuilding(game, 'house', colour, x, wy, side < 0 ? [0, 1] : [0, -1], 0); nh++; }
          x++;
        }
      }
    }
  }
  // lights on every other crossing, roundabouts on a few
  let k = 0;
  for (const x of cols) for (const y of rows) {
    if (hasRoad(game, x, y)) {
      const t = { x, y };
      const pick = k++ % 3 === 0 ? 'roundabout' : 'light';
      const r = act(game, { type: pick, tile: [t.x, t.y] });
      if (!r.ok && pick === 'roundabout') act(game, { type: 'light', tile: [t.x, t.y] });
    }
  }
  return { game, houses: nh, works: nw };
}

export function runStress({ minutes = 240, seed = 1, houses = 600, log = false } = {}) {
  const t0 = Date.now();
  const { game, houses: nh, works: nw } = buildStress(seed, houses);
  const res = { overlaps: 0, nan: 0, maxIdle: 0, maxCars: 0, houses: nh, works: nw };
  const total = minutes * 60 * 20;
  for (let i = 0; i < total; i++) {
    if (game.offer) act(game, { type: 'pick', index: 0 });
    step(game);
    if (game.cars.length > res.maxCars) res.maxCars = game.cars.length;
    if (i % 10 === 0) {
      const a = auditCars(game);
      res.overlaps += a.overlaps; res.nan += a.nan;
      if (a.maxIdle > res.maxIdle) res.maxIdle = a.maxIdle;
    }
    if (log && i % 12000 === 0) console.log('  stress minute', i / 1200, 'cars', game.cars.length, 'trips', game.trips, 'ms', Date.now() - t0);
  }
  res.maxIdle = Math.max(res.maxIdle, game.stats.maxIdle);
  res.trips = game.trips; res.stats = game.stats; res.seconds = (Date.now() - t0) / 1000;
  res.game = game;
  return res;
}

// ---------- command line ----------
function args() {
  const a = {}, v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    if (v[i].startsWith('--')) {
      const k = v[i].slice(2);
      if (i + 1 < v.length && !v[i + 1].startsWith('--')) a[k] = v[++i]; else a[k] = true;
    }
  }
  return a;
}

function report(name, r) {
  const ok = r.overlaps === 0 && r.nan === 0 && r.maxIdle <= 120;
  console.log(`${name}: days ${r.days}, score ${r.score.toFixed(1)}, trips ${r.trips}, max cars ${r.maxCars}`);
  console.log(`  checks: overlaps ${r.overlaps}, nan ${r.nan}, longest wait ${r.maxIdle.toFixed(1)}s (limit 120) -> ${ok ? 'PASS' : 'FAIL'}`);
  const g = r.game;
  if (g) console.log(`  houses ${g.houses.length}, works ${g.works.length}, reroutes ${g.stats.reroutes}, gridlock breaks ${g.stats.gridlock}, stranded ${g.stats.stranded}${g.over ? ', game over day ' + g.over.day : ''}`);
  return ok;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const a = args();
  if (a.stress) {
    const minutes = a.minutes ? Number(a.minutes) : 240;
    const r = runStress({ minutes, seed: a.seed ? Number(a.seed) : 1, log: true });
    console.log(`stress: ${r.houses} houses, ${r.works} works, ${minutes} game minutes in ${r.seconds.toFixed(1)} s`);
    r.score = r.game.score; r.days = r.game.time.day;
    process.exit(report('stress', r) ? 0 : 1);
  } else {
    const mapId = a.map || 'plain';
    const t0 = Date.now();
    const r = runGame({ map: loadMap(mapId), seed: Number(a.seed || 1), days: Number(a.days || 60), strategy: a.strategy || 'greedy' });
    const ok = report(`${mapId} seed ${a.seed || 1} ${a.strategy || 'greedy'}`, r);
    console.log(`  run time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    process.exit(ok ? 0 : 1);
  }
}
