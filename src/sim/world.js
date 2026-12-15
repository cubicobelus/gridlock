// Grid, terrain, buildings, spawner, zones and triggers. No DOM, deterministic.
import * as T from '../tuning.js';
import { rnd, rint, shuffle } from './rng.js';

export const DIRS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
export function dirIdx(dx, dy) {
  dx = Math.sign(dx); dy = Math.sign(dy);
  for (let i = 0; i < 8; i++) if (DIRS[i][0] === dx && DIRS[i][1] === dy) return i;
  return -1;
}
export const tkey = (x, y) => x + ',' + y;
export const isLand = (ch) => ch === '.' || ch === 'p';

// Runtime data that is derived from the game state and never saved.
const RTS = new WeakMap();
export function RT(game) { return RTS.get(game); }
export function setRT(game, rt) { RTS.set(game, rt); }
export function makeRT() {
  return {
    occ: new Map(),         // tile idx -> {kind, id}
    adj: new Map(),         // tile idx -> bitmask of surface link directions
    graph: null,
    res: new Map(),         // node key -> [{car, m, g, hold}]
    routeCache: new Map(),
    cacheVer: -1,
    graphVer: 0,
    reach: null,
    zoneTiles: null,
    lightMap: new Map(),
    roundMap: new Set(),
    signMap: new Map(),
    lightCnt: new Map(),
    byId: new Map(),
    worksByColour: new Map(),
    housesByColour: new Map(),
  };
}

export function inB(game, x, y) { return x >= 0 && y >= 0 && x < game.map.w && y < game.map.h; }
export function terr(game, x, y) { return inB(game, x, y) ? game.map.terrain[y][x] : '#'; }
export const idxOf = (game, x, y) => y * game.map.w + x;

export function buildingAt(game, x, y) {
  if (!inB(game, x, y)) return null;
  return RT(game).occ.get(idxOf(game, x, y)) || null;
}

export function doorTile(b) {
  return isWork(b) ? workDoor(b) : [b.x + b.door[0], b.y + b.door[1]];
}
export function isWork(b) { return b.tier !== undefined; }
export function workDoor(w) {
  const [dx, dy] = w.door;
  if (dy === -1) return [w.x, w.y - 1];
  if (dy === 1) return [w.x, w.y + 2];
  if (dx === -1) return [w.x - 1, w.y];
  return [w.x + 2, w.y];
}
export function footprint(b) {
  if (isWork(b)) return [[b.x, b.y], [b.x + 1, b.y], [b.x, b.y + 1], [b.x + 1, b.y + 1]];
  return [[b.x, b.y]];
}

export function rebuildIndex(game) {
  const rt = RT(game);
  rt.occ.clear(); rt.byId.clear();
  rt.worksByColour.clear(); rt.housesByColour.clear();
  for (const h of game.houses) {
    rt.occ.set(idxOf(game, h.x, h.y), { kind: 'house', id: h.id });
    rt.byId.set(h.id, h);
    if (!rt.housesByColour.has(h.colour)) rt.housesByColour.set(h.colour, []);
    rt.housesByColour.get(h.colour).push(h);
  }
  for (const w of game.works) {
    for (const [x, y] of footprint(w)) rt.occ.set(idxOf(game, x, y), { kind: 'work', id: w.id });
    rt.byId.set(w.id, w);
    if (!rt.worksByColour.has(w.colour)) rt.worksByColour.set(w.colour, []);
    rt.worksByColour.get(w.colour).push(w);
  }
  rt.lightMap.clear(); rt.roundMap.clear(); rt.signMap.clear();
  for (const l of game.lights) rt.lightMap.set(tkey(l.x, l.y), l);
  for (const s of game.signs || []) rt.signMap.set(tkey(s.x, s.y), s);
  for (const r of game.roundabouts) rt.roundMap.add(tkey(r.x, r.y));
}

// ---------- reachability: where could a road ever go ----------
export function computeReach(game) {
  const { w, h } = game.map;
  const parent = new Int32Array(w * h);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); };
  const land = (x, y) => isLand(terr(game, x, y));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!land(x, y)) continue;
    for (let d = 0; d < 8; d++) {
      const [dx, dy] = DIRS[d];
      const nx = x + dx, ny = y + dy;
      if (!inB(game, nx, ny)) continue;
      if (land(nx, ny)) {
        if (dx !== 0 && dy !== 0 && !land(x + dx, y) && !land(x, y + dy)) continue;
        union(y * w + x, ny * w + nx);
      } else {
        // jump over water (<= 4) or hill/water (<= 6)
        let n = 0, cx = nx, cy = ny, onlyWater = true, ok = true;
        while (inB(game, cx, cy) && !land(cx, cy)) {
          const ch = terr(game, cx, cy);
          if (ch === '#') { ok = false; break; }
          if (ch !== '~') onlyWater = false;
          n++; cx += dx; cy += dy;
        }
        if (!ok || !inB(game, cx, cy) || !land(cx, cy)) continue;
        if ((onlyWater && n <= T.BRIDGE_MAX_WATER) || n <= T.TUNNEL_MAX) union(y * w + x, cy * w + cx);
      }
    }
  }
  const comp = new Int32Array(w * h);
  for (let i = 0; i < comp.length; i++) comp[i] = find(i);
  return comp;
}

export function zoneTiles(game) {
  const rt = RT(game);
  if (rt.zoneTiles) return rt.zoneTiles;
  rt.zoneTiles = (game.def.zones || []).map((z) => {
    const set = new Set(); const arr = [];
    for (const [rx, ry, rw, rh] of z.rects) {
      for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) {
        const i = idxOf(game, x, y);
        if (inB(game, x, y) && !set.has(i)) { set.add(i); arr.push([x, y]); }
      }
    }
    return arr;
  });
  return rt.zoneTiles;
}

// ---------- buildings ----------
export function addBuilding(game, kind, colour, x, y, door, born) {
  const id = game.nextId++;
  let b;
  if (kind === 'house') {
    b = { id, x, y, colour, door: door.slice(), born, car: { st: 'home', t: 0, w: null, t0: 0 } };
    game.houses.push(b);
  } else {
    b = { id, x, y, colour, door: door.slice(), ring: 0, trips: 0, tier: 1, born, demand: 0, dAcc: 0, store: 0, warn: 0 };
    game.works.push(b);
  }
  rebuildIndex(game);
  if (!game.colours.includes(colour)) game.colours.push(colour);
  return b;
}

function blockedTiles(game) {
  const rt = RT(game);
  const set = new Set();
  for (const h of game.houses) { const [dx, dy] = doorTile(h); set.add(idxOf(game, dx, dy)); }
  for (const w of game.works) { const [dx, dy] = doorTile(w); set.add(idxOf(game, dx, dy)); }
  for (const [i, m] of rt.adj) if (m) set.add(i);
  for (const t of game.tunnels) { set.add(idxOf(game, t.a[0], t.a[1])); set.add(idxOf(game, t.b[0], t.b[1])); }
  for (const t of game.highways) { set.add(idxOf(game, t.a[0], t.a[1])); set.add(idxOf(game, t.b[0], t.b[1])); }
  for (const r of game.roundabouts) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (inB(game, r.x + dx, r.y + dy)) set.add(idxOf(game, r.x + dx, r.y + dy));
    }
  }
  return set;
}

const DOOR_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function tileOpen(game, rt, blocked, x, y) {
  if (terr(game, x, y) !== '.') return false;
  const i = idxOf(game, x, y);
  return !rt.occ.has(i) && !blocked.has(i);
}
function doorOpen(game, rt, doorSet, x, y) {
  if (!isLand(terr(game, x, y))) return false;
  const i = idxOf(game, x, y);
  return !rt.occ.has(i) && !doorSet.has(i);
}

function mainComps(game) {
  const rt = RT(game);
  if (!rt.reach) rt.reach = computeReach(game);
  const set = new Set();
  for (const b of [...game.houses, ...game.works]) {
    const [dx, dy] = doorTile(b);
    set.add(rt.reach[idxOf(game, dx, dy)]);
  }
  return set;
}

function openZoneIdx(game, colour, kind) {
  const day = game.time.day;
  const zs = game.def.zones || [];
  const key = kind === 'house' ? 'houseColours' : 'workColours';
  const any = [], strict = [];
  const triggered = new Set((game.def.triggers || []).map((t) => t.zone));
  zs.forEach((z, i) => {
    if (z.open > day) return;
    // a zone whose tool comes from a card gets no workplaces until the card has had time to arrive
    const delay = z.workDelay !== undefined ? z.workDelay : triggered.has(z.name) ? T.TRIGGER_ZONE_WORK_DELAY : 0;
    if (kind === 'work' && day < z.open + delay) return;
    any.push(i);
    if (!z[key] || z[key].includes(colour)) strict.push(i);
  });
  return { any, strict };
}

function collectHouseSpots(game, rt, colour, zoneIdxs) {
  const blocked = blockedTiles(game);
  const doorSet = new Set();
  for (const b of [...game.houses, ...game.works]) { const [dx, dy] = doorTile(b); doorSet.add(idxOf(game, dx, dy)); }
  const comps = mainComps(game);
  const zt = zoneTiles(game);
  const seen = new Set();
  const spots = [];
  const mine = [...game.houses.filter((h) => h.colour === colour), ...game.works.filter((w) => w.colour === colour)];
  const all = [...game.houses, ...game.works];
  for (const zi of zoneIdxs) for (const [x, y] of zt[zi]) {
    const i = idxOf(game, x, y);
    if (seen.has(i)) continue; seen.add(i);
    if (!tileOpen(game, rt, blocked, x, y)) continue;
    // keep a free tile around every building
    let tooClose = false;
    for (const b of all) {
      const fp = footprint(b);
      for (const [fx, fy] of fp) if (Math.max(Math.abs(fx - x), Math.abs(fy - y)) < 2) { tooClose = true; break; }
      if (tooClose) break;
    }
    if (tooClose) continue;
    spots.push([x, y]);
  }
  return { spots, doorSet, comps, mine, all };
}

function pickDoor(game, rt, doorSet, comps, x, y, rng, size) {
  const order = shuffle(rng, [0, 1, 2, 3]);
  for (const di of order) {
    const [dx, dy] = DOOR_DIRS[di];
    let tx, ty;
    if (size === 1) { tx = x + dx; ty = y + dy; }
    else if (dy === -1) { tx = x; ty = y - 1; }
    else if (dy === 1) { tx = x; ty = y + 2; }
    else if (dx === -1) { tx = x - 1; ty = y; }
    else { tx = x + 2; ty = y; }
    if (!doorOpen(game, rt, doorSet, tx, ty)) continue;
    if (!comps.has(rt.reach[idxOf(game, tx, ty)])) continue;
    return [dx, dy];
  }
  return null;
}

function spawnHouse(game, colour) {
  const rt = RT(game);
  const zi = openZoneIdx(game, colour, 'house');
  const tries = [zi.strict, zi.any];
  for (const zs of tries) {
    if (!zs.length) continue;
    const { spots, doorSet, comps, mine } = collectHouseSpots(game, rt, colour, zs);
    if (!spots.length) continue;
    // Mixed town, not colour zones (Ethan, 2026-11-22): a new house goes near
    // the town, preferably 5 to 11 tiles from its colour's nearest workplace,
    // so trips cross other colours' streets but not the whole map (2026-11-24:
    // 'at least 6' alone scattered a new colour all over).
    const classes = [[], [], []];
    const allB = [...game.houses, ...game.works];
    const myWorks = mine.filter(isWork);
    for (const [x, y] of spots) {
      let dWork = Infinity;
      for (const b of myWorks) dWork = Math.min(dWork, Math.hypot(b.x + 1 - x - 0.5, b.y + 1 - y - 0.5));
      let dAny = Infinity;
      for (const b of allB) {
        const c = isWork(b) ? [b.x + 1, b.y + 1] : [b.x + 0.5, b.y + 0.5];
        dAny = Math.min(dAny, Math.hypot(c[0] - x - 0.5, c[1] - y - 0.5));
      }
      const near = dAny <= T.SPAWN_NEAR_ANY;
      const band = dWork >= T.HOUSE_FROM_WORK[0] && dWork <= T.HOUSE_FROM_WORK[1];
      const cls = near && band ? 0 : near ? 1 : 2;
      classes[cls].push([x, y]);
    }
    for (const list of classes) {
      if (!list.length) continue;
      const order = shuffle(game.rng, list.slice());
      for (const [x, y] of order) {
        const door = pickDoor(game, rt, doorSet, comps, x, y, game.rng, 1);
        if (door) return addBuilding(game, 'house', colour, x, y, door, game.time.step);
      }
    }
  }
  return null;
}

function spawnWork(game, colour, nearHouse) {
  const rt = RT(game);
  const zi = openZoneIdx(game, colour, 'work');
  const tries = nearHouse ? [zi.strict, zi.any] : [zi.strict, zi.any];
  const housesC = game.houses.filter((h) => h.colour === colour);
  for (const zs of tries) {
    if (!zs.length) continue;
    const blocked = blockedTiles(game);
    const doorSet = new Set();
    for (const b of [...game.houses, ...game.works]) { const [dx, dy] = doorTile(b); doorSet.add(idxOf(game, dx, dy)); }
    const comps = mainComps(game);
    const zt = zoneTiles(game);
    const seen = new Set();
    const classes = [[], []];
    const all = [...game.houses, ...game.works];
    for (const zi2 of zs) for (const [x, y] of zt[zi2]) {
      const i = idxOf(game, x, y);
      if (seen.has(i)) continue; seen.add(i);
      let ok = true;
      for (let dy = 0; dy < 2 && ok; dy++) for (let dx = 0; dx < 2; dx++) if (!tileOpen(game, rt, blocked, x + dx, y + dy)) { ok = false; break; }
      if (!ok) continue;
      for (const b of all) {
        for (const [fx, fy] of footprint(b)) {
          if (fx >= x - 1 && fx <= x + 2 && fy >= y - 1 && fy <= y + 2) { ok = false; break; }
        }
        if (!ok) break;
      }
      if (!ok) continue;
      let sum = 0;
      for (const h of housesC) sum += Math.hypot(h.x + 0.5 - x - 1, h.y + 0.5 - y - 1);
      const avg = housesC.length ? sum / housesC.length : 6;
      classes[avg >= T.WORK_FROM_HOUSES[0] && avg <= T.WORK_FROM_HOUSES[1] ? 0 : 1].push([x, y]);
    }
    for (const list of classes) {
      if (!list.length) continue;
      const order = shuffle(game.rng, list.slice());
      for (const [x, y] of order) {
        const door = pickDoor(game, rt, doorSet, comps, x, y, game.rng, 2);
        if (door) return addBuilding(game, 'work', colour, x, y, door, game.time.step);
      }
    }
  }
  return null;
}

function counts(game, colour) {
  return {
    houses: game.houses.filter((h) => h.colour === colour).length,
    works: game.works.filter((w) => w.colour === colour).length,
  };
}

function pickHouseColour(game) {
  let best = null, bestR = Infinity;
  const order = shuffle(game.rng, game.colours.slice());
  for (const c of order) {
    const n = counts(game, c);
    const r = n.houses / Math.max(1, n.works * T.HOUSES_PER_WORK);
    if (r < bestR - 1e-9) { bestR = r; best = c; }
  }
  return best;
}

// A colour gets another workplace only once its existing ones are served and
// WORK_START_HOUSES houses are left over for the new one (2026-11-24: lime had
// 2 workplaces for 3 houses). The colour with the most spare houses goes first;
// if none qualifies the slot becomes a house.
function pickWorkColour(game) {
  let best = null, bestSpare = -Infinity;
  for (const c of shuffle(game.rng, game.colours.slice())) {
    const n = counts(game, c);
    const spare = n.houses - T.HOUSES_PER_WORK * n.works;
    if (spare >= T.WORK_START_HOUSES && spare > bestSpare) { bestSpare = spare; best = c; }
  }
  return best;
}

function emit(game, ev) { game.events.push(ev); }

function announce(game, b, kind, newColour) {
  emit(game, { type: 'spawn', kind, id: b.id, colour: b.colour, newColour: !!newColour });
}

// One building at a time (2026-11-24): a day brings 1 building (2 and 3 later
// on); every WORK_EVERY-th building is a workplace. A colour day brings the new
// colour's workplace and first house instead. Pure function of the day.
export function perDay(day) {
  for (const [upTo, n] of T.BUILDINGS_PER_DAY) if (day <= upTo) return n;
  return 1;
}
export function kindsForDay(day) {
  const ci = T.COLOUR_DAYS.indexOf(day);
  if (ci >= 0) return [{ kind: 'pair', colour: T.COLOURS[ci + 1] }];
  let before = 0; // buildings scheduled on earlier days (colour days skipped)
  for (let d = 2; d < day; d++) if (!T.COLOUR_DAYS.includes(d)) before += perDay(d);
  const out = [];
  for (let i = 0; i < perDay(day); i++) out.push({ kind: (before + i + 1) % T.WORK_EVERY === 0 ? 'work' : 'house' });
  return out;
}

export function spawnKinds(game, list) {
  for (const k of list) {
    if (k.kind === 'pair') {
      const c = k.colour;
      if (!c) continue;
      const hadColour = game.colours.includes(c);
      const h = spawnHouse(game, c);
      if (h) { announce(game, h, 'house', !hadColour); }
      if (h || true) {
        const w = spawnWork(game, c, true);
        if (w) announce(game, w, 'work', !hadColour && !h);
      }
    } else if (k.kind === 'work') {
      const c = pickWorkColour(game);
      let b = null;
      if (c) b = spawnWork(game, c, false);
      if (b) announce(game, b, 'work', false);
      else {
        const hc = pickHouseColour(game);
        const h = hc && spawnHouse(game, hc);
        if (h) announce(game, h, 'house', false);
      }
    } else {
      const c = pickHouseColour(game);
      const h = c && spawnHouse(game, c);
      if (h) announce(game, h, 'house', false);
    }
  }
}

// Called at the start of each new day (day >= 2).
export function fireTriggers(game, day, forcedTrigger) {
  for (const z of game.def.zones || []) {
    if (z.open === day) {
      for (const t of game.def.triggers || []) {
        if (t.when === 'zoneOpens' && t.zone === z.name) forcedTrigger(t.give);
      }
    }
  }
}

export function spawnDay(game, forcedTrigger) {
  const day = game.time.day;
  fireTriggers(game, day, forcedTrigger);
  if (game.spawn.done[day]) return;
  spawnKinds(game, kindsForDay(day));
}

// Downside card: the next two days' buildings arrive at once.
export function spawnAhead(game, n) {
  let d = game.time.day;
  let done = 0;
  while (done < n && d < game.time.day + 20) {
    d++;
    if (game.spawn.done[d]) continue;
    const ks = kindsForDay(d);
    spawnKinds(game, ks);
    game.spawn.done[d] = true;
    done += ks.length;
  }
}
