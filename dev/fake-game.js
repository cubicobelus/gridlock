// Stand-in for src/sim/game.js, only for testing the client (?fake=1). Not a real sim:
// cars random-walk along links, rings creep up, one building a day. Same exports as the contract.
export const STEP_MS = 50;

function mapFrom(id, name, blurb, w, h, paint) {
  const rows = Array.from({ length: h }, () => Array(w).fill('.'));
  paint(rows, w, h);
  return { id, name, blurb, size: [w, h], terrain: rows.map(r => r.join('')) };
}
export const FAKE_MAPS = [
  mapFrom('plain', 'Plain town', 'Flat land with a park to route around.', 40, 24, (r) => {
    for (let y = 9; y < 14; y++) for (let x = 18; x < 24; x++) r[y][x] = 'p';
    for (let y = 16; y < 19; y++) for (let x = 8; x < 11; x++) r[y][x] = '~';
  }),
  mapFrom('river', 'River city', 'A river splits the town in two.', 44, 26, (r, w, h) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = 20 + Math.round(Math.sin(y / 5) * 3) + (y > 14 ? (y - 14) : 0); if (x >= c && x < c + 3) r[y][x] = '~'; }
  }),
  mapFrom('ridge', 'Ridge valley', 'A ridge between two valleys.', 44, 26, (r, w, h) => {
    for (let y = 2; y < h; y++) for (let x = 20; x < 25; x++) r[y][x] = '^';
    for (let y = 18; y < 22; y++) for (let x = 6; x < 12; x++) r[y][x] = '~';
  }),
];

let rngS = 1;
const rnd = () => { rngS = (rngS * 1664525 + 1013904223) >>> 0; return rngS / 4294967296; };
const k = (x, y) => x + ',' + y;
const sign = Math.sign;

export function createGame(map, seed) {
  rngS = (seed | 0) + 1;
  const g = {
    seed, mapId: map.id, started: false,
    time: { step: 0, day: 1, dayFrac: 0, weekday: 0 },
    map: { w: map.terrain[0].length, h: map.terrain.length, terrain: map.terrain.slice() },
    links: [], tunnels: [], highways: [], lights: [], roundabouts: [],
    houses: [{ id: 1, x: 4, y: 10, colour: 'amber', door: [1, 0], born: 0 }],
    works: [{ id: 1, x: 14, y: 9, colour: 'amber', door: [-1, 0], ring: 0, trips: 0, tier: 1, born: 0 }],
    cars: [], inventory: { road: 30, light: 1, roundabout: 1, bridge: 1, tunnel: 1, highway: 1 },
    offer: null, score: 0, trips: 0, avgCommute: 0, over: null, colours: ['amber'], _ev: [], _id: 10, _offered: false,
  };
  return g;
}

const tileSet = g => { const s = new Set(); for (const l of g.links) { s.add(k(...l.a)); s.add(k(...l.b)); } return s; };
const terr = (g, x, y) => (x < 0 || y < 0 || x >= g.map.w || y >= g.map.h) ? '#' : g.map.terrain[y][x];
const isBuilding = (g, x, y) => g.houses.some(h => h.x === x && h.y === y) || g.works.some(w => x >= w.x && x < w.x + 2 && y >= w.y && y < w.y + 2);
const fail = reason => ({ ok: false, reason });
const straight = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1]; return (dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy)) && (dx || dy); };
const along = (a, b) => { const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])), dx = sign(b[0] - a[0]), dy = sign(b[1] - a[1]); return Array.from({ length: n + 1 }, (_, i) => [a[0] + dx * i, a[1] + dy * i]); };
const degree = (g, t) => g.links.filter(l => k(...l.a) === k(...t) || k(...l.b) === k(...t)).length;

export function canAct(g, a) {
  if (g.over) return fail('Run is over');
  const inv = g.inventory;
  switch (a.type) {
    case 'road': {
      const { from, to } = a;
      if (Math.abs(from[0] - to[0]) > 1 || Math.abs(from[1] - to[1]) > 1 || (from[0] === to[0] && from[1] === to[1])) return fail('Too far');
      for (const t of [from, to]) { const c = terr(g, t[0], t[1]); if (c !== '.' && c !== 'p') return fail("Can't build here"); if (isBuilding(g, t[0], t[1])) return fail('Building in the way'); }
      const s = tileSet(g); const need = (s.has(k(...from)) ? 0 : 1) + (s.has(k(...to)) ? 0 : 1);
      if (need > inv.road) return fail('No road left');
      return { ok: true };
    }
    case 'erase': return { ok: true };
    case 'light': case 'roundabout':
      if (inv[a.type] < 1) return fail('None left');
      if (degree(g, a.tile) < 3) return fail('Needs a crossing');
      return { ok: true };
    case 'bridge': {
      if (inv.bridge < 1) return fail('None left');
      const p = a.path, mid = p.slice(1, -1);
      if (mid.length < 1 || mid.length > 4 || mid.some(t => terr(g, t[0], t[1]) !== '~')) return fail('Bridges need water');
      if (terr(g, ...p[0]) !== '.' || terr(g, ...p[p.length - 1]) !== '.') return fail('Land at both ends');
      return { ok: true };
    }
    case 'tunnel': {
      if (inv.tunnel < 1) return fail('None left');
      if (!straight(a.a, a.b)) return fail('Straight or 45 degrees');
      const p = along(a.a, a.b), mid = p.slice(1, -1);
      if (mid.length < 1 || mid.length > 6 || mid.some(t => !'^~'.includes(terr(g, t[0], t[1])))) return fail('Tunnels need a hill');
      return { ok: true };
    }
    case 'highway': {
      if (inv.highway < 1) return fail('None left');
      if (!straight(a.a, a.b)) return fail('Straight or 45 degrees');
      const n = along(a.a, a.b).length - 1; if (n < 4 || n > 40) return fail('4 to 40 tiles long');
      return { ok: true };
    }
    case 'pick': return g.offer && g.offer[a.index] ? { ok: true } : fail('No card');
  }
  return fail('Unknown action');
}

export function act(g, a) {
  const c = canAct(g, a); if (!c.ok) return c;
  const inv = g.inventory;
  if (a.type === 'road') {
    const s = tileSet(g); inv.road -= (s.has(k(...a.from)) ? 0 : 1) + (s.has(k(...a.to)) ? 0 : 1);
    if (!g.links.some(l => (k(...l.a) === k(...a.from) && k(...l.b) === k(...a.to)) || (k(...l.b) === k(...a.from) && k(...l.a) === k(...a.to)))) g.links.push({ a: a.from, b: a.to, kind: 'road' });
    if (!g.started) { g.started = true; g._ev.push({ type: 'placed', tool: 'road' }); if (!g._offered) { g._offered = true; makeOffer(g); } }
  } else if (a.type === 'erase') {
    const before = tileSet(g).size, t = a.tile;
    g.links = g.links.filter(l => k(...l.a) !== k(...t) && k(...l.b) !== k(...t));
    inv.road += before - tileSet(g).size;
    g.lights = g.lights.filter(l => !(l.x === t[0] && l.y === t[1])); if (g.lights.length < 0) inv.light++;
    for (const [list, tool] of [[g.tunnels, 'tunnel'], [g.highways, 'highway']]) {
      for (let i = list.length - 1; i >= 0; i--) if (k(...list[i].a) === k(...t) || k(...list[i].b) === k(...t) || (tool === 'tunnel' && along(list[i].a, list[i].b).some(p => k(...p) === k(...t)))) { list.splice(i, 1); inv[tool]++; }
    }
    g.roundabouts = g.roundabouts.filter(r => !(r.x === t[0] && r.y === t[1]));
  } else if (a.type === 'light') { inv.light--; g.lights.push({ x: a.tile[0], y: a.tile[1], phase: 'ns' }); g._ev.push({ type: 'placed', tool: 'light' }); }
  else if (a.type === 'roundabout') { inv.roundabout--; g.roundabouts.push({ x: a.tile[0], y: a.tile[1] }); g._ev.push({ type: 'placed', tool: 'roundabout' }); }
  else if (a.type === 'bridge') { inv.bridge--; for (let i = 0; i < a.path.length - 1; i++) g.links.push({ a: a.path[i], b: a.path[i + 1], kind: 'bridge' }); g._ev.push({ type: 'placed', tool: 'bridge' }); }
  else if (a.type === 'tunnel') { inv.tunnel--; g.tunnels.push({ a: a.a, b: a.b }); g._ev.push({ type: 'placed', tool: 'tunnel' }); }
  else if (a.type === 'highway') { inv.highway--; g.highways.push({ a: a.a, b: a.b }); g._ev.push({ type: 'placed', tool: 'highway' }); }
  else if (a.type === 'pick') {
    const o = g.offer[a.index]; g.offer = null; inv.road += o.road || 0; if (o.tool !== 'road') inv[o.tool] = (inv[o.tool] || 0) + 1;
  }
  return { ok: true };
}

function makeOffer(g) {
  g.offer = [
    { tool: 'roundabout', road: 10, title: 'Roundabout', give: '+10 road', downside: null },
    { tool: 'highway', road: 0, title: 'Highway', give: 'One highway, two ramps', downside: null },
    { tool: 'road', road: 60, title: 'Big road pack', give: '+60 road', downside: 'Demand +15% this week' },
  ];
  g._ev.push({ type: 'offer' });
}

function spawnBuilding(g) {
  const colours = ['amber', 'cyan', 'pink', 'lime', 'violet'], id = g._id++, isWork = g.time.day % 3 === 0;
  const newColour = g.time.day % 7 === 0 && g.colours.length < 5; if (newColour) g.colours.push(colours[g.colours.length]);
  const colour = newColour ? colours[g.colours.length - 1] : g.colours[Math.floor(rnd() * g.colours.length)];
  for (let tries = 0; tries < 200; tries++) {
    const x = 2 + Math.floor(rnd() * (g.map.w - 6)), y = 2 + Math.floor(rnd() * (g.map.h - 6));
    const sz = isWork ? 2 : 1; let ok = true;
    for (let i = -1; i <= sz; i++) for (let j = -1; j <= sz; j++) { if (terr(g, x + i, y + j) !== '.' || isBuilding(g, x + i, y + j)) ok = false; }
    if (!ok) continue;
    if (isWork) g.works.push({ id, x, y, colour, door: [0, 1], ring: 0, trips: 0, tier: 1, born: g.time.step });
    else g.houses.push({ id, x, y, colour, door: [0, 1], born: g.time.step });
    g._ev.push({ type: 'spawn', kind: isWork ? 'work' : 'house', id, colour, newColour });
    return;
  }
}

export function step(g) {
  if (g.over || !g.started) return;
  const t = g.time; t.step++; t.dayFrac = (t.step % 1200) / 1200;
  if (t.step % 1200 === 0) {
    t.day++; t.weekday = (t.day - 1) % 7; g._ev.push({ type: 'day', day: t.day }); spawnBuilding(g);
    if (t.weekday === 6) makeOffer(g);
  }
  // cars
  const adj = new Map();
  for (const l of g.links) for (const [p, q] of [[l.a, l.b], [l.b, l.a]]) { const kk = k(...p); if (!adj.has(kk)) adj.set(kk, []); adj.get(kk).push(q); }
  const keys = [...adj.keys()];
  if (keys.length && g.cars.length < 18 && t.step % 25 === 0) {
    const [x, y] = keys[Math.floor(rnd() * keys.length)].split(',').map(Number), n = adj.get(k(x, y))[0];
    g.cars.push({ id: g._id++, colour: g.colours[Math.floor(rnd() * g.colours.length)], x: x + .5, y: y + .5, dx: 0, dy: 0, braking: false, layer: 'surface', tx: n[0], ty: n[1], fx: x, fy: y });
  }
  if (g.highways.length && !g.cars.some(c => c.layer === 'highway') && t.step % 40 === 0) { const h = g.highways[0]; g.cars.push({ id: g._id++, colour: 'cyan', x: h.a[0] + .5, y: h.a[1] + .5, dx: 1, dy: 0, braking: false, layer: 'highway', hw: h, dir: 1, prog: 0 }); }
  if (g.tunnels.length && !g.cars.some(c => c.layer === 'tunnel') && t.step % 40 === 0) { const h = g.tunnels[0]; g.cars.push({ id: g._id++, colour: 'pink', x: h.a[0] + .5, y: h.a[1] + .5, dx: 1, dy: 0, braking: false, layer: 'tunnel', hw: h, dir: 1, prog: 0 }); }
  for (let i = g.cars.length - 1; i >= 0; i--) {
    const c = g.cars[i];
    if (c.hw) {
      const a = c.hw.a, b = c.hw.b, L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      c.prog += c.dir * (c.layer === 'highway' ? .25 : .1); if (c.prog > L) c.dir = -1; if (c.prog < 0) c.dir = 1;
      c.x = a[0] + .5 + ux * c.prog; c.y = a[1] + .5 + uy * c.prog; c.dx = ux * c.dir; c.dy = uy * c.dir; continue;
    }
    const dx = c.tx + .5 - c.x, dy = c.ty + .5 - c.y, d = Math.hypot(dx, dy), sp = .125;
    c.braking = (t.step + c.id) % 90 < 12;
    const v = c.braking ? sp * .3 : sp;
    if (d <= v) {
      c.x = c.tx + .5; c.y = c.ty + .5; const opts = (adj.get(k(c.tx, c.ty)) || []).filter(n => !(n[0] === c.fx && n[1] === c.fy));
      const w = g.works.find(w => { const dt = [w.x + w.door[0], w.y + w.door[1]]; return dt[0] === c.tx && dt[1] === c.ty; });
      if (w && c.colour === w.colour) { g.cars.splice(i, 1); w.trips++; g.trips++; g.score += .8; g.avgCommute = 41; w.ring = Math.max(0, w.ring - .05); g._ev.push({ type: 'arrive', colour: c.colour, workId: w.id }); continue; }
      c.fx = c.tx; c.fy = c.ty; const n = opts.length ? opts[Math.floor(rnd() * opts.length)] : [c.fx - (c.dx > 0 ? 1 : -1) * 0 + 0, c.fy];
      if (opts.length) { c.tx = n[0]; c.ty = n[1]; } else { const back = (adj.get(k(c.tx, c.ty)) || [[c.tx, c.ty]])[0]; c.tx = back[0]; c.ty = back[1]; }
    } else { c.dx = dx / d; c.dy = dy / d; c.x += c.dx * v; c.y += c.dy * v; }
  }
  for (const w of g.works) {
    const before = w.ring; w.ring = Math.min(1, w.ring + .00012 * (1 + g.time.day * .1));
    if (before < .75 && w.ring >= .75) g._ev.push({ type: 'warn', workId: w.id, level: 1 });
    if (w.ring >= 1) { g.over = { day: t.day, score: Math.round(g.score), workId: w.id }; g._ev.push({ type: 'over' }); break; }
  }
}

export function drainEvents(g) { const e = g._ev; g._ev = []; return e; }
export function serialize(g) { return JSON.stringify(g); }
export function load(s) { return JSON.parse(s); }
