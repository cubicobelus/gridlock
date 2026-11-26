// Road tiles -> lane graph (surface, bridge, tunnel and highway layers), and the build actions.
import * as T from '../tuning.js';
import { DIRS, RT, dirIdx, tkey, isLand, inB, terr, idxOf, buildingAt } from './world.js';

const fail = (reason) => ({ ok: false, reason });
const OK = { ok: true };

// ---------- adjacency ----------
export function rebuildAdj(game) {
  const rt = RT(game);
  rt.adj.clear();
  const w = game.map.w;
  for (const l of game.links) {
    const [ax, ay] = l.a, [bx, by] = l.b;
    const i = dirIdx(bx - ax, by - ay);
    const ia = ay * w + ax, ib = by * w + bx;
    rt.adj.set(ia, (rt.adj.get(ia) || 0) | (1 << i));
    rt.adj.set(ib, (rt.adj.get(ib) || 0) | (1 << ((i + 4) % 8)));
  }
}
export function maskAt(game, x, y) {
  if (!inB(game, x, y)) return 0;
  return RT(game).adj.get(idxOf(game, x, y)) || 0;
}
export function bitCount(m) { let n = 0; while (m) { n += m & 1; m >>= 1; } return n; }
export const hasRoad = (game, x, y) => maskAt(game, x, y) !== 0;
export function hasLink(game, ax, ay, bx, by) {
  const i = dirIdx(bx - ax, by - ay);
  return i >= 0 && (maskAt(game, ax, ay) & (1 << i)) !== 0;
}
// nearest of the 8 directions to any vector (highways may run at any angle)
export function nearDir(dx, dy) { return ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 2) % 8 + 8) % 8; }
function angleDiff(i, j) { const d = Math.abs(i - j); return Math.min(d, 8 - d); }

// directions (as bits) of the tunnel and highway ramps that start on a tile
export function rampBits(game, x, y) {
  let m = 0;
  for (const t of [...game.tunnels, ...game.highways]) {
    if (t.a[0] === x && t.a[1] === y) m |= 1 << nearDir(t.b[0] - t.a[0], t.b[1] - t.a[1]);
    if (t.b[0] === x && t.b[1] === y) m |= 1 << nearDir(t.a[0] - t.b[0], t.a[1] - t.b[1]);
  }
  return m;
}
// Real directions (unit vectors) of the ramps leaving a tile. Highways run at
// any angle, so the check against roads uses the true angle, not the nearest
// of 8 (2026-11-24: a road straight down from a shallow highway's ramp was
// refused though it runs nowhere near the deck).
function rampVecs(game, x, y) {
  const out = [];
  for (const t of [...game.tunnels, ...game.highways]) {
    for (const [p, q] of [[t.a, t.b], [t.b, t.a]]) {
      if (p[0] !== x || p[1] !== y) continue;
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      out.push([(q[0] - p[0]) / l, (q[1] - p[1]) / l]);
    }
  }
  return out;
}
const RAMP_COS = Math.cos(46 * Math.PI / 180); // a road within 45 degrees of a ramp runs under its deck
function nearRamp(vx, vy, ramps) {
  const l = Math.hypot(vx, vy) || 1;
  return ramps.some(([rx, ry]) => (vx * rx + vy * ry) / l > RAMP_COS);
}
function rampClash(game, x, y, i, vec) {
  // a ramp ray may not lie along, or within 45 degrees of, a road link
  const m = maskAt(game, x, y), [ux, uy] = vec || DIRS[i];
  for (let j = 0; j < 8; j++) if ((m & (1 << j)) && nearRamp(DIRS[j][0], DIRS[j][1], [[ux / Math.hypot(ux, uy), uy / Math.hypot(ux, uy)]])) return true;
  return false;
}

// a diagonal road cutting past this tile's corner (B-2: no ramp may go here)
function diagonalPastCorner(game, x, y) {
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    if (hasLink(game, x + dx, y, x, y + dy)) return true;
  }
  return false;
}

// Can a road leave a tile that has roads `m`, in direction i? Two roads 45
// degrees apart are fine only when one of them runs straight on through the
// tile (a slant joining a straight road), whichever is drawn first.
function mergeOK(m, i) {
  for (let k = 0; k < 8; k++) {
    if (!T.MERGES && (m & (1 << k)) && angleDiff(i, k) === 1) return false;
    if (T.MERGE_ANY) continue;
    if (!(m & (1 << k)) || angleDiff(i, k) !== 1) continue;
    if (!(m & (1 << ((k + 4) % 8))) && !(m & (1 << ((i + 4) % 8)))) return false;
  }
  return true;
}

const blockedTile =(game, x, y) => !isLand(terr(game, x, y)) || !!buildingAt(game, x, y);

// ---------- validation of one road link ----------
export function validateLink(game, ax, ay, bx, by, extraMaskA = 0, extraMaskB = 0) {
  if (!inB(game, ax, ay) || !inB(game, bx, by)) return fail("Can't build here");
  if (!isLand(terr(game, ax, ay)) || !isLand(terr(game, bx, by))) return fail("Can't build here");
  if (buildingAt(game, ax, ay) || buildingAt(game, bx, by)) return fail('Building in the way');
  const dx = bx - ax, dy = by - ay;
  if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) return fail('Roads join neighbouring tiles');
  const i = dirIdx(dx, dy);
  if (hasLink(game, ax, ay, bx, by)) return fail('Already a road');
  if (dx !== 0 && dy !== 0) {
    if (blockedTile(game, ax + dx, ay) && blockedTile(game, ax, ay + dy)) return fail("Can't squeeze through");
    // the opposite diagonal would cross it
    if (hasLink(game, ax + dx, ay, ax, ay + dy)) return fail('Roads would cross');
    // a diagonal cuts past the corners of the two tiles beside it; a ramp on
    // either of them comes within a car width of it (B-2)
    if (rampBits(game, ax + dx, ay) || rampBits(game, ax, ay + dy)) return fail('Too close to a ramp');
  }
  const ma = maskAt(game, ax, ay) | extraMaskA, mb = maskAt(game, bx, by) | extraMaskB;
  // A slanted road may join a straight road that runs on through the tile: a
  // merge (see markMerges). Ethan, 2026-11-22. Any other pair of roads 45
  // degrees apart (a bare hairpin corner) is still refused; the drawing input
  // steps around it.
  if (!mergeOK(ma, i) || !mergeOK(mb, (i + 4) % 8)) return fail('Too sharp a turn');
  if (nearRamp(dx, dy, rampVecs(game, ax, ay)) || nearRamp(-dx, -dy, rampVecs(game, bx, by))) return fail('Too close to a ramp');
  const cost = (ma ? 0 : 1) + (mb ? 0 : 1);
  return { ok: true, cost };
}

function line(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return null;
  if (dx !== 0 && dy !== 0 && Math.abs(dx) !== Math.abs(dy)) return null;
  const n = Math.max(Math.abs(dx), Math.abs(dy));
  return { n, sx: Math.sign(dx), sy: Math.sign(dy) };
}

function needItem(game, tool, name) {
  if (game.inventory[tool] < 1) return fail('No ' + name + ' left');
  return OK;
}

// ---------- actions ----------
function actRoad(game, a, commit) {
  const [ax, ay] = a.from || [], [bx, by] = a.to || [];
  if (ax === undefined || bx === undefined) return fail("Can't build here");
  const v = validateLink(game, ax, ay, bx, by);
  if (!v.ok) return v;
  if (game.inventory.road < v.cost) return fail('No road left');
  if (commit) {
    game.inventory.road -= v.cost;
    if (!hasRoad(game, ax, ay)) game.paid[idxOf(game, ax, ay)] = true;
    if (!hasRoad(game, bx, by)) game.paid[idxOf(game, bx, by)] = true;
    game.links.push({ a: [ax, ay], b: [bx, by], kind: 'road' });
    game.started = true;
  }
  return OK;
}

function actLight(game, a, commit) {
  const [x, y] = a.tile || [];
  if (!inB(game, x, y)) return fail("Can't build here");
  if (bitCount(maskAt(game, x, y)) < 3) return fail('Needs a crossing of 3 roads');
  if (game.lights.some((l) => l.x === x && l.y === y)) return fail('Already has a light');
  if (game.roundabouts.some((r) => r.x === x && r.y === y)) return fail('Roundabout already here');
  if (signAt(game, x, y)) return fail('Remove the sign first');
  const n = needItem(game, 'light', 'traffic light');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.light--;
    game.lights.push({ x, y, phase: 0, t: 0, next: 0 });
    game.events.push({ type: 'placed', tool: 'light' });
  }
  return OK;
}

function actRoundabout(game, a, commit) {
  const [x, y] = a.tile || [];
  if (!inB(game, x, y)) return fail("Can't build here");
  if (bitCount(maskAt(game, x, y)) < 3) return fail('Needs a crossing of 3 roads');
  if (game.roundabouts.some((r) => r.x === x && r.y === y)) return fail('Roundabout already here');
  if (game.lights.some((l) => l.x === x && l.y === y)) return fail('Remove the light first');
  if (signAt(game, x, y)) return fail('Remove the sign first');
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (buildingAt(game, x + dx, y + dy)) return fail('Needs a free 3x3 area');
  }
  const n = needItem(game, 'roundabout', 'roundabout');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.roundabout--;
    game.roundabouts.push({ x, y });
    // the ring covers its 3x3: road tiles under it are given back (2026-11-24,
    // Ethan). They stay as road but are no longer paid, so erasing them later
    // gives nothing back and nothing can be refunded twice.
    const rb = game.roundabouts[game.roundabouts.length - 1];
    rb.freed = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!inB(game, x + dx, y + dy)) continue;
      const idx = idxOf(game, x + dx, y + dy);
      if (game.paid[idx] && maskAt(game, x + dx, y + dy)) { delete game.paid[idx]; game.inventory.road++; rb.freed.push(idx); }
    }
    game.events.push({ type: 'placed', tool: 'roundabout' });
  }
  return OK;
}

function actBridge(game, a, commit) {
  const p = a.path;
  if (!Array.isArray(p) || p.length < 3 || p.length > 2 + T.BRIDGE_MAX_WATER) {
    return fail(p && p.length > 2 + T.BRIDGE_MAX_WATER ? 'Bridge too long' : 'Bridges need water');
  }
  const first = p[0], last = p[p.length - 1];
  const dx = p[1][0] - first[0], dy = p[1][1] - first[1];
  if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) return fail('Bridges run straight');
  for (let i = 1; i < p.length; i++) {
    if (p[i][0] - p[i - 1][0] !== dx || p[i][1] - p[i - 1][1] !== dy) return fail('Bridges run straight');
  }
  if (!isLand(terr(game, first[0], first[1])) || !isLand(terr(game, last[0], last[1]))) return fail('Bridges need land at both ends');
  if (buildingAt(game, first[0], first[1]) || buildingAt(game, last[0], last[1])) return fail('Building in the way');
  for (let i = 1; i < p.length - 1; i++) {
    if (terr(game, p[i][0], p[i][1]) !== '~') return fail('Bridges need water');
    if (maskAt(game, p[i][0], p[i][1])) return fail('Already bridged');
  }
  const i0 = dirIdx(dx, dy);
  const ma = maskAt(game, first[0], first[1]), mb = maskAt(game, last[0], last[1]);
  for (let j = 0; j < 8; j++) {
    if ((ma & (1 << j)) && angleDiff(i0, j) === 1) return fail('Too sharp a turn');
    if ((mb & (1 << j)) && angleDiff((i0 + 4) % 8, j) === 1) return fail('Too sharp a turn');
  }
  // a bridge along a tunnel or highway ramp would share its lane at the portal (B-3)
  if (nearRamp(dx, dy, rampVecs(game, first[0], first[1])) || nearRamp(-dx, -dy, rampVecs(game, last[0], last[1]))) return fail('Too close to a ramp');
  const n = needItem(game, 'bridge', 'bridge');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.bridge--;
    const id = game.nextId++;
    game.bridges.push({ id, path: p.map((q) => [q[0], q[1]]) });
    for (let i = 1; i < p.length; i++) game.links.push({ a: [p[i - 1][0], p[i - 1][1]], b: [p[i][0], p[i][1]], kind: 'bridge', bid: id });
    game.events.push({ type: 'placed', tool: 'bridge' });
    game.started = true;
  }
  return OK;
}

function actTunnel(game, a, commit) {
  const A = a.a, B = a.b;
  if (!A || !B) return fail("Can't build here");
  const ln = line(A, B);
  if (!ln) return fail('Tunnels run straight');
  if (!isLand(terr(game, A[0], A[1])) || !isLand(terr(game, B[0], B[1]))) return fail('Tunnels need land at both ends');
  if (buildingAt(game, A[0], A[1]) || buildingAt(game, B[0], B[1])) return fail('Building in the way');
  const between = ln.n - 1;
  if (between < 1) return fail('Tunnels need a hill or water to go under');
  if (between > T.TUNNEL_MAX) return fail('Tunnel too long');
  for (let i = 1; i < ln.n; i++) {
    const ch = terr(game, A[0] + ln.sx * i, A[1] + ln.sy * i);
    if (ch !== '^' && ch !== '~') return fail('Tunnels go under hills or water');
  }
  if (rampClash(game, A[0], A[1], dirIdx(ln.sx, ln.sy)) || rampClash(game, B[0], B[1], dirIdx(-ln.sx, -ln.sy))) return fail('Too sharp a turn');
  if (rampBits(game, A[0], A[1]) || rampBits(game, B[0], B[1])) return fail('A ramp is already there');
  if (diagonalPastCorner(game, A[0], A[1]) || diagonalPastCorner(game, B[0], B[1])) return fail('Too close to a diagonal road');
  const n = needItem(game, 'tunnel', 'tunnel');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.tunnel--;
    game.tunnels.push({ id: game.nextId++, a: [A[0], A[1]], b: [B[0], B[1]] });
    game.events.push({ type: 'placed', tool: 'tunnel' });
  }
  return OK;
}

function actHighway(game, a, commit) {
  const A = a.a, B = a.b;
  if (!A || !B) return fail("Can't build here");
  // any angle (2026-11-24); length is the straight distance between the ramps
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (!(len >= T.HIGHWAY_MIN)) return fail('Highway too short');
  if (len > T.HIGHWAY_MAX + 1e-9) return fail('Highway too long');
  const ia = nearDir(B[0] - A[0], B[1] - A[1]), ib = nearDir(A[0] - B[0], A[1] - B[1]);
  if (!isLand(terr(game, A[0], A[1])) || !isLand(terr(game, B[0], B[1]))) return fail('Ramps need land');
  if (buildingAt(game, A[0], A[1]) || buildingAt(game, B[0], B[1])) return fail('Building in the way');
  if (rampClash(game, A[0], A[1], ia, [B[0] - A[0], B[1] - A[1]]) || rampClash(game, B[0], B[1], ib, [A[0] - B[0], A[1] - B[1]])) return fail('Too sharp a turn');
  if (rampBits(game, A[0], A[1]) || rampBits(game, B[0], B[1])) return fail('A ramp is already there');
  if (diagonalPastCorner(game, A[0], A[1]) || diagonalPastCorner(game, B[0], B[1])) return fail('Too close to a diagonal road');
  const n = needItem(game, 'highway', 'highway');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.highway--;
    game.highways.push({ id: game.nextId++, a: [A[0], A[1]], b: [B[0], B[1]] });
    game.events.push({ type: 'placed', tool: 'highway' });
  }
  return OK;
}

// ---------- priority sign ----------
// A sign on a crossing names one road line (direction % 4, as lights do). Cars
// on that line never stop there; cars from the side roads stop and wait for a
// gap (traffic.js). Clicking a sign again turns it to the next line.
const signAt = (game, x, y) => (game.signs || []).find((s) => s.x === x && s.y === y) || null;
function axesAt(game, x, y) {
  const m = maskAt(game, x, y), cnt = [0, 0, 0, 0];
  for (let j = 0; j < 8; j++) if (m & (1 << j)) cnt[j % 4]++;
  return cnt;
}
// the line a new sign takes: the one with the most arms (the through road)
function bestAxis(cnt) { let b = -1; for (let k = 0; k < 4; k++) if (cnt[k] && (b < 0 || cnt[k] > cnt[b])) b = k; return b; }
function actSign(game, a, commit) {
  const [x, y] = a.tile || [];
  if (!inB(game, x, y)) return fail("Can't build here");
  if (bitCount(maskAt(game, x, y)) < 3) return fail('Needs a crossing of 3 roads');
  if (game.lights.some((l) => l.x === x && l.y === y)) return fail('Light already here');
  if (game.roundabouts.some((r) => r.x === x && r.y === y)) return fail('Roundabout already here');
  const cnt = axesAt(game, x, y), s = signAt(game, x, y);
  if (a.line !== undefined && !(a.line >= 0 && a.line < 4 && cnt[a.line])) return fail('No road that way');
  if (s) {
    // turn it to the next road line (free)
    let line = a.line;
    if (line === undefined) { line = s.line; for (let k = 1; k <= 4; k++) if (cnt[(s.line + k) % 4]) { line = (s.line + k) % 4; break; } }
    if (line === s.line) return fail('Only one way to point it');
    if (commit) s.line = line;
    return OK;
  }
  const n = needItem(game, 'sign', 'priority sign');
  if (!n.ok) return n;
  if (commit) {
    game.inventory.sign--;
    game.signs.push({ x, y, line: a.line !== undefined ? a.line : bestAxis(cnt) });
    game.events.push({ type: 'placed', tool: 'sign' });
  }
  return OK;
}

// ---------- one-way streets and fast lanes (painted along roads) ----------
// l.ow = 1: cars only drive a -> b; -1: only b -> a. l.fast: FAST_SPEED times
// the speed. Each painted link uses one tile of the tool; turning a one-way
// round is free. A one-way may never leave a car with no way back.
function linkAt(game, p, q) {
  for (const l of game.links) {
    if (l.a[0] === p[0] && l.a[1] === p[1] && l.b[0] === q[0] && l.b[1] === q[1]) return l;
    if (l.b[0] === p[0] && l.b[1] === p[1] && l.a[0] === q[0] && l.a[1] === q[1]) return l;
  }
  return null;
}
// One-way links that join two groups of tiles cars cannot drive both ways
// between (strongly connected components of the tile graph). None means every
// tile can reach every tile it is joined to.
export function trappedLinks(game) {
  const w = game.map.w, fwd = new Map(), back = new Map();
  const add = (m, i, j) => { let l = m.get(i); if (!l) { l = []; m.set(i, l); } l.push(j); };
  const arc = (i, j) => { add(fwd, i, j); add(back, j, i); if (!fwd.has(j)) fwd.set(j, []); if (!back.has(i)) back.set(i, []); };
  for (const l of game.links) {
    const ia = l.a[1] * w + l.a[0], ib = l.b[1] * w + l.b[0];
    if (l.ow !== -1) arc(ia, ib);
    if (l.ow !== 1) arc(ib, ia);
  }
  for (const t of [...game.tunnels, ...game.highways]) {
    const ia = t.a[1] * w + t.a[0], ib = t.b[1] * w + t.b[0];
    arc(ia, ib); arc(ib, ia);
  }
  // Kosaraju, iterative
  const seen = new Set(), order = [];
  for (const r of [...fwd.keys()].sort((x, y) => x - y)) {
    if (seen.has(r)) continue;
    seen.add(r);
    const st = [[r, 0]];
    while (st.length) {
      const top = st[st.length - 1], nb = fwd.get(top[0]);
      if (top[1] < nb.length) { const j = nb[top[1]++]; if (!seen.has(j)) { seen.add(j); st.push([j, 0]); } }
      else { order.push(top[0]); st.pop(); }
    }
  }
  const comp = new Map();
  let c = 0;
  for (let k = order.length - 1; k >= 0; k--) {
    const r = order[k];
    if (comp.has(r)) continue;
    c++; comp.set(r, c);
    const st = [r];
    while (st.length) { const i = st.pop(); for (const j of back.get(i) || []) if (!comp.has(j)) { comp.set(j, c); st.push(j); } }
  }
  return game.links.filter((l) => l.ow && comp.get(l.a[1] * w + l.a[0]) !== comp.get(l.b[1] * w + l.b[0]));
}
// after roads are taken away: one-ways that now trap cars turn back into two-way roads (refunded)
function fixOneWays(game) {
  for (let guard = 0; guard < 64; guard++) {
    const bad = trappedLinks(game);
    if (!bad.length) return;
    for (const l of bad) { delete l.ow; game.inventory.oneway = (game.inventory.oneway || 0) + 1; }
  }
}
function actPaint(game, a, commit) {
  const what = a.what;
  if (what !== 'oneway' && what !== 'fast') return fail('Nothing to do');
  const p = a.from, q = a.to;
  if (!p || !q) return fail('Needs a road');
  const l = linkAt(game, p, q);
  if (!l) return fail('Needs a road');
  if (l.kind !== 'road') return fail('Not on a bridge');
  const name = what === 'oneway' ? 'one-way tiles' : 'fast lane tiles';
  if (what === 'oneway') {
    const want = a.value ? (l.a[0] === p[0] && l.a[1] === p[1] ? 1 : -1) : 0, old = l.ow || 0;
    if (want === old) return fail(want ? 'Already one-way' : 'Not one-way');
    const cost = (want ? 1 : 0) - (old ? 1 : 0);
    if (cost > 0 && !(game.inventory.oneway >= 1)) return fail('No ' + name + ' left');
    if (want) {
      l.ow = want;
      const bad = trappedLinks(game).length > 0;
      if (old) l.ow = old; else delete l.ow;
      if (bad) return fail('Cars could not get back');
    }
    if (commit) { if (want) l.ow = want; else delete l.ow; game.inventory.oneway -= cost; }
    return OK;
  }
  const want = a.value ? 1 : 0, old = l.fast ? 1 : 0;
  if (want === old) return fail(want ? 'Already a fast lane' : 'Not a fast lane');
  if (want && !(game.inventory.fast >= 1)) return fail('No ' + name + ' left');
  if (commit) { if (want) l.fast = 1; else delete l.fast; game.inventory.fast -= want - old; }
  return OK;
}

function actErase(game, a, commit) {
  const [x, y] = a.tile || [];
  if (!inB(game, x, y)) return fail('Nothing to erase');
  const here = (p) => p[0] === x && p[1] === y;
  const touching = game.links.some((l) => here(l.a) || here(l.b));
  const lt = game.lights.some((l) => l.x === x && l.y === y);
  const rb = game.roundabouts.some((r) => r.x === x && r.y === y);
  const tn = game.tunnels.some((t) => here(t.a) || here(t.b));
  const hw = game.highways.some((t) => here(t.a) || here(t.b));
  const sg = !!signAt(game, x, y);
  if (!touching && !lt && !rb && !tn && !hw && !sg) return fail('Nothing to erase');
  if (!commit) return OK;

  const inv = game.inventory;
  const touched = new Set();
  const touchTile = (p) => touched.add(p[0] + ',' + p[1]);
  // bridges touching this tile go entirely
  const bridgeIds = new Set();
  for (const l of game.links) if (l.kind === 'bridge' && (here(l.a) || here(l.b))) bridgeIds.add(l.bid);
  for (const id of bridgeIds) { inv.bridge++; }
  game.bridges = game.bridges.filter((b) => !bridgeIds.has(b.id));
  const keep = [];
  for (const l of game.links) {
    const goes = here(l.a) || here(l.b) || (l.kind === 'bridge' && bridgeIds.has(l.bid));
    if (goes) {
      touchTile(l.a); touchTile(l.b);
      if (l.ow) inv.oneway = (inv.oneway || 0) + 1;
      if (l.fast) inv.fast = (inv.fast || 0) + 1;
    } else keep.push(l);
  }
  game.links = keep;
  // tools on this tile
  const lights = game.lights.length;
  game.lights = game.lights.filter((l) => !(l.x === x && l.y === y));
  inv.light += lights - game.lights.length;
  const sgs = game.signs.length;
  game.signs = game.signs.filter((s) => !(s.x === x && s.y === y));
  inv.sign += sgs - game.signs.length;
  const rbs = game.roundabouts.length;
  game.roundabouts = game.roundabouts.filter((r) => !(r.x === x && r.y === y));
  inv.roundabout += rbs - game.roundabouts.length;
  const tns = game.tunnels.length;
  game.tunnels = game.tunnels.filter((t) => !(here(t.a) || here(t.b)));
  inv.tunnel += tns - game.tunnels.length;
  const hws = game.highways.length;
  game.highways = game.highways.filter((t) => !(here(t.a) || here(t.b)));
  inv.highway += hws - game.highways.length;
  rebuildAdj(game);
  // tiles that lost their last road give their cost back; tools needing 3 roads go away
  for (const s of touched) {
    const [tx, ty] = s.split(',').map(Number);
    const m = maskAt(game, tx, ty);
    const idx = idxOf(game, tx, ty);
    if (m === 0 && game.paid[idx]) { delete game.paid[idx]; inv.road++; }
    if (bitCount(m) < 3) {
      const l0 = game.lights.length;
      game.lights = game.lights.filter((l) => !(l.x === tx && l.y === ty));
      inv.light += l0 - game.lights.length;
      const r0 = game.roundabouts.length;
      game.roundabouts = game.roundabouts.filter((r) => !(r.x === tx && r.y === ty));
      inv.roundabout += r0 - game.roundabouts.length;
      const s0 = game.signs.length;
      game.signs = game.signs.filter((s) => !(s.x === tx && s.y === ty));
      inv.sign += s0 - game.signs.length;
    } else {
      // a sign whose road line went now points along the busiest one left
      const s = signAt(game, tx, ty), cnt = s ? axesAt(game, tx, ty) : null;
      if (s && !cnt[s.line]) s.line = bestAxis(cnt);
    }
  }
  fixOneWays(game);
  if (game.paid[idxOf(game, x, y)] && maskAt(game, x, y) === 0) { delete game.paid[idxOf(game, x, y)]; inv.road++; }
  return OK;
}

// Undo of a placed tool (B-1): takes just the tool away, roads stay. A
// roundabout takes back the road it gave for the tiles under it.
function actUnplace(game, a, commit) {
  const [x, y] = a.tile || [];
  if (a.what === 'light') {
    const i = game.lights.findIndex((l) => l.x === x && l.y === y);
    if (i < 0) return fail('Nothing to undo');
    if (commit) { game.lights.splice(i, 1); game.inventory.light++; }
    return OK;
  }
  if (a.what === 'roundabout') {
    const i = game.roundabouts.findIndex((r) => r.x === x && r.y === y);
    if (i < 0) return fail('Nothing to undo');
    const rb = game.roundabouts[i], back = (rb.freed || []).filter((idx) => !game.paid[idx] && (rt(game).adj.get(idx) || 0));
    if (game.inventory.road < back.length) return fail('Not enough road to undo');
    if (commit) {
      game.roundabouts.splice(i, 1); game.inventory.roundabout++;
      for (const idx of back) { game.paid[idx] = true; game.inventory.road--; }
    }
    return OK;
  }
  if (a.what === 'highway') {
    const i = game.highways.findIndex((h) => h.id === a.id);
    if (i < 0) return fail('Nothing to undo');
    if (commit) { game.highways.splice(i, 1); game.inventory.highway++; fixOneWays(game); }
    return OK;
  }
  if (a.what === 'sign') {
    const i = game.signs.findIndex((s) => s.x === x && s.y === y);
    if (i < 0) return fail('Nothing to undo');
    if (commit) { game.signs.splice(i, 1); game.inventory.sign++; }
    return OK;
  }
  return fail('Nothing to undo');
}
const rt = (game) => RT(game);

const ACTIONS = {
  road: actRoad, erase: actErase, light: actLight, roundabout: actRoundabout,
  bridge: actBridge, tunnel: actTunnel, highway: actHighway, unplace: actUnplace,
  sign: actSign, paint: actPaint,
};

export function runAction(game, action, commit) {
  const f = action && ACTIONS[action.type];
  if (!f) return null;
  return f(game, action, commit);
}

// ---------- the lane graph ----------
const unit = (dx, dy) => { const l = Math.hypot(dx, dy); return [dx / l, dy / l]; };

export function buildGraph(game) {
  const rt = RT(game);
  const nodes = new Map(), edges = new Map();
  const mkNode = (key, x, y, layer) => {
    let n = nodes.get(key);
    if (!n) {
      n = { key, x, y, layer, out: [], in: [], round: rt.roundMap.has(key), light: rt.lightMap.get(key) || null, sign: rt.signMap.get(key) || null };
      nodes.set(key, n);
    }
    return n;
  };
  const addEdge = (from, to, kind, layer, vmax, lanes) => {
    const a = nodes.get(from), b = nodes.get(to);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const dx = (b.x - a.x) / len, dy = (b.y - a.y) / len;
    const id = from + '>' + to;
    const e = {
      id, from, to, len, dx, dy, di: nearDir(dx, dy), layer, vmax, lanes, kind,
      fx: a.x, fy: a.y, q: lanes === 2 ? [[], []] : [[]],
    };
    edges.set(id, e); a.out.push(e); b.in.push(e);
    return e;
  };
  for (const l of game.links) {
    const ka = tkey(l.a[0], l.a[1]), kb = tkey(l.b[0], l.b[1]);
    mkNode(ka, l.a[0], l.a[1], 'surface'); mkNode(kb, l.b[0], l.b[1], 'surface');
  }
  for (const l of game.links) {
    const ka = tkey(l.a[0], l.a[1]), kb = tkey(l.b[0], l.b[1]);
    const v = l.fast ? T.V_ROAD * T.FAST_SPEED : T.V_ROAD;
    if (l.ow !== -1) addEdge(ka, kb, 'link', 'surface', v, 1);
    if (l.ow !== 1) addEdge(kb, ka, 'link', 'surface', v, 1);
  }
  const layer = (list, tag, name, ramp, vmain, lanes) => {
    for (const t of list) {
      const [ux, uy] = unit(t.b[0] - t.a[0], t.b[1] - t.a[1]);
      const ka = tag + t.id + 'a', kb = tag + t.id + 'b';
      const ax = t.a[0] + ux * ramp, ay = t.a[1] + uy * ramp, bx = t.b[0] - ux * ramp, by = t.b[1] - uy * ramp;
      mkNode(ka, ax, ay, name); mkNode(kb, bx, by, name);
      addEdge(ka, kb, 'main', name, vmain, lanes);
      addEdge(kb, ka, 'main', name, vmain, lanes);
      for (const [sk, lk, sx, sy] of [[tkey(t.a[0], t.a[1]), ka, 0, 0], [tkey(t.b[0], t.b[1]), kb, 0, 0]]) {
        const sn = nodes.get(sk);
        if (!sn) continue;
        addEdge(sk, lk, 'ramp', name, T.V_ROAD, 1);
        addEdge(lk, sk, 'ramp', name, T.V_ROAD, 1);
      }
    }
  };
  layer(game.tunnels, 'T', 'tunnel', T.TUNNEL_RAMP, T.V_ROAD, 1);
  layer(game.highways, 'H', 'highway', T.HIGHWAY_RAMP, T.V_HIGHWAY, 2);
  markMerges(nodes, edges);
  // connected components (undirected)
  const comp = new Map();
  let cid = 0;
  for (const key of nodes.keys()) {
    if (comp.has(key)) continue;
    cid++;
    const stack = [key]; comp.set(key, cid);
    while (stack.length) {
      const k = stack.pop();
      const n = nodes.get(k);
      for (const e of n.out) if (!comp.has(e.to)) { comp.set(e.to, cid); stack.push(e.to); }
      for (const e of n.in) if (!comp.has(e.from)) { comp.set(e.from, cid); stack.push(e.from); }
    }
  }
  let hasHighway = game.highways.length > 0;
  return { nodes, edges, comp, hasHighway };
}

// ---------- merges (two roads leaving one tile 45 degrees apart) ----------
// Where two roads leave a tile 45 degrees apart, the inner lanes of the pair
// (one coming in, one going out) cross a little outside the crossing zone.
// That crossing becomes part of the node: the incoming lane stops further back
// (e.stopTo) and a car leaving on the other lane keeps its reservation until it
// is past the crossing (e.clearFrom). node.mp lists the movement pairs that
// meet there: [din of the incoming lane, dout of the outgoing lane].
// The lanes meet at 45 degrees. A car stopped d before the crossing is d * 0.71
// from the other lane, so it stops ~0.22-0.24 back; a leaving car keeps the
// crossing until it is 0.2 past it.
const MERGE_STOP = 0.24, MERGE_RELEASE = 0.2;
function markMerges(nodes, edges) {
  const o = T.LANE_OFFSET;
  for (const n of nodes.values()) {
    if (n.layer !== 'surface') continue;
    // the roads leaving n by direction, with their lane in and lane out (a
    // one-way street has only one of them)
    const roads = new Map();
    const road = (d) => { let r = roads.get(d); if (!r) { r = { d, in: null, out: null }; roads.set(d, r); } return r; };
    for (const e of n.out) if (e.kind === 'link') road(e.di).out = e;
    for (const e of n.in) if (e.kind === 'link') road((e.di + 4) % 8).in = e;
    for (const ru0 of roads.values()) for (const rw0 of roads.values()) {
      if (ru0 === rw0 || angleDiff(ru0.d, rw0.d) !== 1) continue;
      // incoming lane of road u (car heading toward n), outgoing lane of road w
      const ein = ru0.in, ew = rw0.out;
      if (!ein || !ew) continue;
      const u = [-ein.dx, -ein.dy], w = [ew.dx, ew.dy], ru = right(u), rw = right(w);
      // s1*u - o*ru = s2*w + o*rw
      const bx = o * (ru[0] + rw[0]), by = o * (ru[1] + rw[1]);
      const det = u[0] * -w[1] - u[1] * -w[0];
      if (Math.abs(det) < 1e-9) continue;
      const s1 = (bx * -w[1] - by * -w[0]) / det, s2 = (u[0] * by - u[1] * bx) / det;
      if (!(s1 > 0 && s2 > 0 && s1 < 1 && s2 < 1)) continue;
      const eout = ew;
      // The waiting car stops before the lanes cross. On a one-tile road that
      // is up to 0.4 into the tile, a hair inside the crossing behind it, which
      // traffic.js lets it release at its stop line (holding both deadlocked).
      ein.stopTo = Math.max(ein.stopTo || T.STOP_D, Math.min(s1 + MERGE_STOP, ein.len - 0.4));
      // A leaving car keeps the crossing until past the lanes' crossing point;
      // it never has to stop before that (the far end's stop line is beyond it,
      // and cars only enter a road with room to get that far).
      eout.clearFrom = Math.max(eout.clearFrom || T.STOP_D, Math.min(s2 + MERGE_RELEASE, eout.len - T.STOP_D - 0.03));
      (n.mp || (n.mp = [])).push([ein.di, eout.di]);
    }
  }
}

// ---------- movements (the path a car sweeps through a crossing) ----------
// movement id = din * 9 + dout ; 8 = none (spawn / arrival)
export const MV = (din, dout) => din * 9 + dout;
const U = DIRS.map(([dx, dy]) => unit(dx, dy));
const right = (d) => [-d[1], d[0]];

// A movement is a short path in node-local coordinates, parametrised by u in [-ZONE_R, +ZONE_R]
// (distance along the car's way, negative before the node centre).
function specOf(din, dout) {
  const R = T.ZONE_R, o = T.LANE_OFFSET;
  if (din === 8 && dout === 8) return null;
  if (din === 8) return { k: 'start', d: U[dout], r: right(U[dout]), o };
  if (dout === 8) return { k: 'end', d: U[din], r: right(U[din]), o };
  const diff = angleDiff(din, dout);
  const a = U[din], b = U[dout], ra = right(a), rb = right(b);
  const p0 = [-a[0] * R + ra[0] * o, -a[1] * R + ra[1] * o];
  const p2 = [b[0] * R + rb[0] * o, b[1] * R + rb[1] * o];
  if (diff >= 3) return { k: 'wide', a, b, ra, rb, o };
  let p1;
  if (diff === 0) p1 = [(p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2];
  else {
    const c1 = [ra[0] * o, ra[1] * o], c2 = [rb[0] * o, rb[1] * o];
    const cr = a[0] * b[1] - a[1] * b[0];
    const t = ((c2[0] - c1[0]) * b[1] - (c2[1] - c1[1]) * b[0]) / cr;
    p1 = [c1[0] + a[0] * t, c1[1] + a[1] * t];
  }
  return { k: 'bez', p0, p1, p2 };
}
const SPECS = [];
for (let din = 0; din < 9; din++) for (let dout = 0; dout < 9; dout++) SPECS[MV(din, dout)] = specOf(din, dout);

// local position of a car u along movement m (u clamped to the zone)
export function movePoint(m, u) {
  const R = T.ZONE_R;
  const sp = SPECS[m];
  if (!sp) return [0, 0];
  if (sp.k === 'start') { const t = Math.max(0, Math.min(R, u)); return [sp.r[0] * sp.o + sp.d[0] * t, sp.r[1] * sp.o + sp.d[1] * t]; }
  if (sp.k === 'end') { const t = Math.max(-R, Math.min(0, u)); return [sp.r[0] * sp.o + sp.d[0] * t, sp.r[1] * sp.o + sp.d[1] * t]; }
  if (sp.k === 'wide') {
    if (u < 0) return [sp.ra[0] * sp.o + sp.a[0] * Math.max(-R, u), sp.ra[1] * sp.o + sp.a[1] * Math.max(-R, u)];
    return [sp.rb[0] * sp.o + sp.b[0] * Math.min(R, u), sp.rb[1] * sp.o + sp.b[1] * Math.min(R, u)];
  }
  const t = Math.max(0, Math.min(1, (u + R) / (2 * R))), v = 1 - t;
  return [v * v * sp.p0[0] + 2 * v * t * sp.p1[0] + t * t * sp.p2[0], v * v * sp.p0[1] + 2 * v * t * sp.p1[1] + t * t * sp.p2[1]];
}

function samples(m) {
  const R = T.ZONE_R;
  const sp = SPECS[m];
  if (!sp) return [];
  const pts = [];
  if (sp.k === 'wide') return null;
  const [u0, u1] = sp.k === 'start' ? [0, R] : sp.k === 'end' ? [-R, 0] : [-R, R];
  const n = 16;
  for (let k = 0; k <= n; k++) pts.push(movePoint(m, u0 + (u1 - u0) * k / n));
  return pts;
}

function sectorMask(din, dout) {
  if (din === 8 && dout === 8) return 0;
  if (din === 8) return 1 << dout;
  if (dout === 8) return 1 << ((din + 4) % 8);
  const e = (din + 4) % 8, x = dout;
  if (e === x) return 255;
  let m = 0, s = e;
  for (let k = 0; k < 8; k++) { m |= 1 << s; if (s === x) break; s = (s + 7) % 8; }
  return m;
}

// two cars conflict when their paths pass closer than this
const CLEAR = 0.24;
const TABLES = { plain: new Uint8Array(81 * 81), plainFull: new Uint8Array(81 * 81), round: new Uint8Array(81 * 81), roundFull: new Uint8Array(81 * 81) };
(function buildTables() {
  const pts = [], masks = [];
  for (let m = 0; m < 81; m++) { pts[m] = samples(m); masks[m] = sectorMask(Math.floor(m / 9), m % 9); }
  for (let m1 = 0; m1 < 81; m1++) for (let m2 = 0; m2 < 81; m2++) {
    // the same move clashes with itself unless both cars are in one lane (the 'plain' tables)
    const p1 = pts[m1], p2 = pts[m2];
    let hit = false;
    if (SPECS[m1] === null || SPECS[m2] === null) hit = false;
    else if (p1 === null || p2 === null) hit = true;
    else {
      outer: for (const a of p1) for (const b of p2) if (Math.hypot(a[0] - b[0], a[1] - b[1]) < CLEAR) { hit = true; break outer; }
    }
    const rh = (masks[m1] & masks[m2]) !== 0;
    const d1 = Math.floor(m1 / 9), d2 = Math.floor(m2 / 9);
    TABLES.plainFull[m1 * 81 + m2] = hit ? 1 : 0;
    TABLES.roundFull[m1 * 81 + m2] = rh ? 1 : 0;
    const same = d1 === d2 && d1 < 8;
    TABLES.plain[m1 * 81 + m2] = hit && !same ? 1 : 0;
    TABLES.round[m1 * 81 + m2] = rh && !same ? 1 : 0;
  }
})();

// sameEdge: both cars come in on the same lane, so they simply follow each other
export function conflicts(node, m1, m2, sameEdge) {
  const t = node.round ? (sameEdge ? TABLES.round : TABLES.roundFull) : (sameEdge ? TABLES.plain : TABLES.plainFull);
  if (t[m1 * 81 + m2] === 1) return true;
  if (node.mp) {
    const i1 = (m1 / 9) | 0, o1 = m1 % 9, i2 = (m2 / 9) | 0, o2 = m2 % 9;
    for (const [a, b] of node.mp) if ((i1 === a && o2 === b) || (i2 === a && o1 === b)) return true;
  }
  return false;
}

// speed factor of a movement through a node
export function moveFactor(node, din, dout) {
  if (dout === 8 || din === 8) return 1;
  if (node.round) return T.ROUNDABOUT_FACTOR;
  const d = angleDiff(din, dout);
  return d <= 2 ? T.TURN_FACTOR[d] : T.TURN_FACTOR_WIDE;
}
export function angleIdx(i, j) { return angleDiff(i, j); }
