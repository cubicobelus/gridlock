// Cars, following, crossings, reservations, lights, roundabouts, gridlock check.
import * as T from '../tuning.js';
import { RT, tkey, doorTile } from './world.js';
import { buildGraph, conflicts, moveFactor, movePoint, angleIdx } from './roads.js';
import { findRoute } from './path.js';
import { noteWait } from './insight.js';
import { onArrive, onStrand, onLaunchFail, onLaunched, houseDoorKey, workDoorKey } from './demand.js';

const R = T.STOP_D;
// per-lane stop line and release distance (longer at merges, see markMerges)
const stopTo = (e) => e.stopTo || R;
const clearFrom = (e) => e.clearFrom || R;

// ---------- helpers ----------
// A light gives one green to each road line through it: 0 N-S, 1 NE-SW, 2 E-W, 3 SE-NW.
const lineOf = (di) => di % 4;
const OLD_PHASE = { ns: 0, ew: 2 };
function lightLines(node) {
  const out = [];
  if (node) for (const e of node.in) if (e.layer === node.layer && e.di < 8 && !out.includes(lineOf(e.di))) out.push(lineOf(e.di));
  return out.sort((a, b) => a - b);
}
const getRes = (c, n) => { for (const r of c.rs) if (r.n === n) return r; return null; };

function addRes(rt, key, c, m, step, vlim, hold, ein, ln = 0) {
  const r = { n: key, m, g: step, vlim, hold, ein: ein || null, ln };
  c.rs.push(r);
  let list = rt.res.get(key);
  if (!list) { list = []; rt.res.set(key, list); }
  list.push({ car: c.id, c, m, g: step, r, e: ein || null, ln });
  return r;
}
function dropRes(rt, c, r) {
  const i = c.rs.indexOf(r);
  if (i >= 0) c.rs.splice(i, 1);
  const list = rt.res.get(r.n);
  if (list) {
    const j = list.findIndex((h) => h.r === r);
    if (j >= 0) list.splice(j, 1);
    if (!list.length) rt.res.delete(r.n);
  }
}
export function rebuildRes(game) {
  const rt = RT(game);
  rt.res.clear();
  for (const c of game.cars) {
    for (const r of c.rs) {
      let list = rt.res.get(r.n);
      if (!list) { list = []; rt.res.set(r.n, list); }
      list.push({ car: c.id, c, m: r.m, g: r.g, r, e: r.ein || null, ln: r.ln || 0 });
    }
  }
}

export function edgeOf(rt, c) {
  if (c.gh) return c.gh;
  return rt.graph.edges.get(c.e) || null;
}

export function rebuildLanes(game) {
  const rt = RT(game);
  for (const e of rt.graph.edges.values()) for (const q of e.q) q.length = 0;
  for (const c of game.cars) {
    if (c.gh) continue;
    const e = rt.graph.edges.get(c.e);
    if (e) e.q[c.ln].push(c);
  }
  for (const e of rt.graph.edges.values()) for (const q of e.q) if (q.length > 1) q.sort((a, b) => a.s - b.s || a.id - b.id);
}

// ---------- graph refresh after any change of roads ----------
export function refreshGraph(game) {
  const rt = RT(game);
  const old = rt.graph;
  const g = buildGraph(game);
  rt.graph = g;
  rt.graphVer++;
  if (!game.cars) return;
  const dead = [];
  for (const c of game.cars) {
    if (c.gh) {
      if (!g.nodes.has(c.gh.to)) dead.push(c);
      continue;
    }
    if (!g.edges.has(c.e)) {
      const oe = old ? old.edges.get(c.e) : null;
      if (!ghostify(game, g, c, oe)) dead.push(c);
      continue;
    }
    // validate the planned route
    let prev = g.edges.get(c.e);
    for (let i = 0; i < c.rt.length; i++) {
      const ne = g.edges.get(c.rt[i]);
      if (!ne || ne.from !== prev.to) { c.rt.length = i; c.nr = true; break; }
      prev = ne;
    }
    // reservations on nodes that are gone
    for (const r of c.rs.slice()) if (!g.nodes.has(r.n)) c.rs.splice(c.rs.indexOf(r), 1);
  }
  for (const c of dead) strandCar(game, c);
  if (dead.length) game.cars = game.cars.filter((c) => !dead.includes(c));
  rebuildRes(game);
  rebuildLanes(game);
  // reservations whose movement no longer matches the route are refreshed
  for (const c of game.cars) {
    const e = edgeOf(rt, c);
    if (!e) continue;
    const up = getRes(c, e.to);
    if (up && !c.nr) {
      const nxt = c.rt.length ? g.edges.get(c.rt[0]) : null;
      up.m = e.di * 9 + (nxt ? nxt.di : 8);
    }
  }
  rebuildRes(game);
}

function ghostify(game, g, c, oe) {
  c.rs = [];
  c.nr = true;
  c.rt = [];
  if (!oe) return false;
  if (g.nodes.has(oe.to)) {
    c.gh = { to: oe.to, len: Math.max(0.05, oe.len - c.s), dx: oe.dx, dy: oe.dy, di: oe.di, vmax: T.V_ROAD, layer: oe.layer, kind: 'ghost', gx: c.x - 0.5, gy: c.y - 0.5, from: null };
  } else if (g.nodes.has(oe.from)) {
    c.gh = { to: oe.from, len: Math.max(0.05, c.s), dx: -oe.dx, dy: -oe.dy, di: (oe.di + 4) % 8, vmax: T.V_ROAD, layer: oe.layer, kind: 'ghost', gx: c.x - 0.5, gy: c.y - 0.5, from: null };
  } else return false;
  c.e = null; c.s = 0; c.ln = 0;
  return true;
}

function strandCar(game, c) {
  const rt = RT(game);
  for (const r of c.rs.slice()) dropRes(rt, c, r);
  c.dead = true;
  game.stats.stranded++;
  onStrand(game, c);
}

// ---------- routing for cars ----------
function planCar(game, rt, c, nodeKey, inEdge) {
  const g = rt.graph;
  const inId = inEdge && inEdge.kind !== 'ghost' ? inEdge.id : null;
  const target = c.phase === 'out' ? workDoorKey(game, c.wid) : houseDoorKey(game, c.hid);
  let r = findRoute(game, nodeKey, inId, target);
  // stuck: a car may turn round at the next tile
  if (!r && inId) r = findRoute(game, nodeKey, null, target);
  if (r) { c.rt = r; c.nr = false; return true; }
  if (c.phase === 'out') {
    const home = houseDoorKey(game, c.hid);
    r = findRoute(game, nodeKey, inId, home) || findRoute(game, nodeKey, null, home);
    if (r) {
      c.phase = 'back'; c.rt = r; c.nr = false;
      const w = rt.byId.get(c.wid);
      if (w) w.demand += 1;
      const h = rt.byId.get(c.hid);
      if (h) h.car.st = 'back';
      return true;
    }
  }
  return false;
}

function replanIfNeeded(game, rt, c) {
  const g = rt.graph, step = game.time.step;
  if (c.prio > 0) c.prio--;
  let need = c.nr;
  if (!need && c.rt.length && !g.edges.has(c.rt[0])) need = true;
  const e = edgeOf(rt, c);
  if (!e) return;
  const committed = !c.gh && getRes(c, e.to) && c.s > e.len - stopTo(e) - 1e-6;
  // a long wait: look for another way round
  if (!need && c.stopT >= T.REROUTE_S && !getRes(c, e.to)) {
    c.stopT = 0;
    game.stats.reroutes++;
    const r = findRoute(game, e.to, c.gh ? null : e.id, c.phase === 'out' ? workDoorKey(game, c.wid) : houseDoorKey(game, c.hid));
    if (r) c.rt = r;
    return;
  }
  if (!need) return;
  if ((step + c.id) % 10 !== 0) return;
  const up = getRes(c, e.to);
  if (up && !committed) dropRes(rt, c, up);
  if (planCar(game, rt, c, e.to, e)) {
    c.fail = 0;
    if (up && committed) {
      const nx = c.rt.length ? g.edges.get(c.rt[0]) : null;
      up.m = e.di * 9 + (nx ? nx.di : 8);
    }
    return;
  }
  c.nr = true;
  c.fail = (c.fail || 0) + 1;
  if (c.fail * 0.5 >= T.STRAND_S) strandCar(game, c);
}

// ---------- lights ----------
function updateLights(game, rt) {
  for (const l of game.lights) {
    if (l.phase in OLD_PHASE) l.phase = OLD_PHASE[l.phase];
    if (l.next in OLD_PHASE) l.next = OLD_PHASE[l.next];
    const key = tkey(l.x, l.y), cnt = rt.lightCnt.get(key);
    const lines = lightLines(rt.graph && rt.graph.nodes.get(key));
    l.t++;
    if (l.phase === 'gap') {
      if (l.t >= T.secs(T.LIGHT_GAP_S)) { l.phase = l.next; l.t = 0; }
      continue;
    }
    if (!lines.length) continue;
    if (!lines.includes(l.phase)) { l.phase = lines[0]; l.t = 0; continue; }
    // next line round the cycle with someone waiting
    let nxt = -1;
    for (let k = 1; k < lines.length && nxt < 0; k++) {
      const ln = lines[(lines.indexOf(l.phase) + k) % lines.length];
      if (cnt && cnt[ln].wait > 0) nxt = ln;
    }
    const rCur = cnt ? cnt[l.phase].req : 0;
    if (nxt >= 0 && l.t >= T.secs(T.LIGHT_MIN_GREEN_S) && (l.t >= T.secs(T.LIGHT_MAX_GREEN_S) || rCur === 0)) {
      l.phase = 'gap'; l.next = nxt; l.t = 0;
    }
  }
}

// ---------- stop signs ----------
// A plain crossing of 4+ roads is an all-way stop: each car comes (almost) to a
// stop at the line before it may ask to go. At a T (3 roads) the road running
// straight through has priority and only turning or joining cars stop. Merges,
// lights and roundabouts never stop anyone; a green light lets a whole queue
// through at speed, which is what makes a light worth placing (2026-11-24).
function arms(node) {
  if (node.arms === undefined) node.arms = node.in.filter((e) => e.layer === node.layer).length;
  return node.arms;
}
export function mustStop(node, din, dout) {
  if (din >= 8 || node.light || node.round) return false;
  // priority sign: the main road never stops, side roads always do
  if (node.sign) return lineOf(din) !== node.sign.line;
  const n = arms(node);
  if (n < 3 || (node.mp && n <= 3)) return false;
  return n >= 4 || din !== dout;
}

// ---------- arbitration ----------
// Two cars in the same lane follow each other through a crossing; cars side by
// side in a highway's two lanes do not, so the same move from both lanes clashes.
function sameLane(rq, e, ln) { return rq.edgeId !== null && e === rq.edgeId && (ln || 0) === (rq.ln || 0); }
function rightOf(a, b) {
  // is b on a's right-hand side?
  if (a.din > 7 || b.din > 7) return false;
  const da = a.car.gh ? a.car.gh : a.edge, db = b.car.gh ? b.car.gh : b.edge;
  const cr = da.dx * db.dy - da.dy * db.dx;
  return cr < -0.1;
}

export function orderRequests(node, list) {
  list.sort((a, b) => (b.prio ? 1 : 0) - (a.prio ? 1 : 0) || a.since - b.since || a.car.id - b.car.id);
  const out = [];
  let i = 0;
  while (i < list.length) {
    let j = i;
    while (j < list.length && list[j].since === list[i].since && !!list[j].prio === !!list[i].prio) j++;
    const grp = list.slice(i, j);
    if (grp.length === 1) out.push(grp[0]);
    else {
      while (grp.length) {
        let pick = -1;
        for (let k = 0; k < grp.length && pick < 0; k++) {
          let yields = false;
          for (let m = 0; m < grp.length; m++) {
            if (m === k) continue;
            if (conflicts(node, grp[k].mv, grp[m].mv, sameLane(grp[k], grp[m].edgeId, grp[m].ln)) && rightOf(grp[k], grp[m])) { yields = true; break; }
          }
          if (!yields) pick = k;
        }
        if (pick < 0) pick = 0;
        out.push(grp.splice(pick, 1)[0]);
      }
    }
    i = j;
  }
  return out;
}

function leaderDist(rt, e, rest, i) {
  let best = -Infinity;
  for (const q of e.q) best = Math.max(best, q.length ? q[0].s : Infinity);
  if (best === Infinity && i < 3 && rest.length > i) {
    const e2 = rt.graph.edges.get(rest[i]);
    if (e2) return e.len + leaderDist(rt, e2, rest, i + 1);
  }
  return best;
}

function pickLane(e) {
  if (e.lanes === 1) return 0;
  let best = 0, bs = -1;
  for (let i = 0; i < e.lanes; i++) {
    const t = e.q[i].length ? e.q[i][0].s : Infinity;
    if (t > bs) { bs = t; best = i; }
  }
  return best;
}

// A car on the main road of a priority sign that is about to reach the
// crossing; a side car waits for it unless their paths do not meet.
function mainCarComing(rt, node, mv, sameLaneOf) {
  const line = node.sign.line, g = rt.graph;
  for (const e of node.in) {
    if (e.layer !== node.layer || lineOf(e.di) !== line) continue;
    for (const q of e.q) {
      for (let i = q.length - 1; i >= 0; i--) {
        const o = q[i];
        const d = e.len - stopTo(e) - o.s;
        if (d > T.SIGN_LOOK) break;
        if (getRes(o, node.key) || o.v < 0.2) continue;
        const nx = o.rt.length ? g.edges.get(o.rt[0]) : null;
        const om = e.di * 9 + (nx ? nx.di : 8);
        if (conflicts(node, mv, om, sameLaneOf(e.id, o.ln))) return o;
      }
    }
  }
  return null;
}

function arbitrate(game, rt, key, list, newCars) {
  const g = rt.graph, step = game.time.step;
  const node = g.nodes.get(key);
  let order = orderRequests(node, list);
  // priority sign: main road requests (and anti-gridlock priority) go first
  if (node.sign) {
    const first = (rq) => rq.prio || (rq.din < 8 && lineOf(rq.din) === node.sign.line);
    order = [...order.filter(first), ...order.filter((rq) => !first(rq))];
  }
  let holders = rt.res.get(key);
  if (!holders) { holders = []; }
  const pend = [];
  const cnt = [0, 1, 2, 3].map(() => ({ req: 0, wait: 0 }));
  for (const rq of order) {
    const c = rq.car;
    const axis = rq.din < 8 ? lineOf(rq.din) : null;
    if (axis !== null) cnt[axis].req++;
    const prio = !!rq.prio;
    // light
    if (node.light && axis !== null && !prio && node.light.phase !== axis) {
      cnt[axis].wait++;
      c.bl.push(-1);
      continue;
    }
    let ok = true;
    const blockers = [];
    // all-way stop: cars take turns, one in the crossing at a time
    const turns = !prio && mustStop(node, rq.din, rq.dout);
    for (const h of holders) {
      if (h.car === c.id) continue;
      if (turns || conflicts(node, rq.mv, h.m, sameLane(rq, h.e, h.ln))) { ok = false; blockers.push(h.car); }
    }
    if (ok && !prio) {
      for (const p of pend) if (conflicts(node, rq.mv, p.mv, sameLane(rq, p.edgeId, p.ln))) { ok = false; blockers.push(p.car.id); }
    }
    let roomBlock = false;
    // priority sign: a side car (or one leaving a door here) waits for a gap in
    // the main road's traffic. Not a pending request, so main cars that come
    // after it are never held up by it.
    if (ok && !prio && node.sign && (rq.din >= 8 || lineOf(rq.din) !== node.sign.line)) {
      const o = mainCarComing(rt, node, rq.mv, (eid, ln) => sameLane(rq, eid, ln));
      if (o) { ok = false; roomBlock = true; blockers.push(o.id); }
    }
    // A highway's outer lane joins the inner lane's line as it enters the
    // crossing; it waits while an inner-lane car is beside it or waiting ahead
    // (B-3). Not a pending request, so the inner car is never held up by it.
    if (ok && rq.edge && rq.ln > 0) {
      for (const o of rq.edge.q[0]) {
        if (o.s > c.s - T.HARD_GAP - 0.05 && !getRes(o, key)) { ok = false; roomBlock = true; blockers.push(o.id); break; }
      }
    }
    if (ok && rq.nxt) {
      const d = leaderDist(rt, rq.nxt, rq.rest, 1);
      const cf = clearFrom(rq.nxt), need = prio ? cf + T.HARD_GAP + 0.03 : cf + T.MIN_GAP + 0.05;
      if (d < need) {
        ok = false; roomBlock = true;
        for (const q of rq.nxt.q) if (q.length) blockers.push(q[0].id);
      }
    }
    if (!ok) {
      if (!roomBlock) pend.push(rq);
      if (axis !== null) cnt[axis].wait++;
      for (const b of blockers) c.bl.push(b);
      if (!c.bl.length) c.bl.push(-1);
      continue;
    }
    // grant
    const din = rq.din, dout = rq.dout;
    let vNode = rq.nxt ? Math.min(rq.edge ? rq.edge.vmax : rq.nxt.vmax, rq.nxt.vmax) * moveFactor(node, din, dout) : T.ARRIVE_SPEED;
    const hold = node.round ? step + T.secs(T.ROUNDABOUT_HOLD_S) : 0;
    if (rq.launch) {
      const L = rq.launch;
      const e0 = rq.nxt;
      const nc = {
        id: L.id, colour: L.colour, x: node.x + 0.5, y: node.y + 0.5, dx: e0.dx, dy: e0.dy, braking: false, layer: e0.layer,
        e: e0.id, s: 0, v: 0, ln: pickLane(e0), rt: L.rt.slice(1), nr: false, rs: [], pdx: e0.dx, pdy: e0.dy,
        hid: L.hid, wid: L.wid, phase: L.phase, t0: L.t0, ideal: L.ideal, idle: 0, stopT: 0, ws: null,
        prio: 0, bl: [], gh: null, et: step, fail: 0, dead: false,
      };
      addRes(rt, key, nc, rq.mv, step, vNode, hold, null);
      e0.q[nc.ln].unshift(nc);
      newCars.push(nc);
      L.done = true;
      holders = rt.res.get(key);
      onLaunched(game, L);
    } else {
      addRes(rt, key, c, rq.mv, step, vNode, hold, rq.edgeId, rq.ln);
      c.ws = null; c.prio = 0;
      holders = rt.res.get(key);
    }
    if (!holders) holders = [];
  }
  rt.lightCnt.set(key, cnt);
}

// ---------- following ----------
// A car in the other lane of this highway that has been let into the crossing
// ahead swings onto our line there, so we follow it (B-3).
function mergingAhead(e, c) {
  if (!e.q || e.q.length < 2) return null;
  let best = null;
  for (let l = 0; l < e.q.length; l++) {
    if (l === c.ln) continue;
    for (const o of e.q[l]) {
      if (o.s <= c.s || !getRes(o, e.to)) continue;
      const d = o.s - c.s;
      if (!best || d < best.d) best = { d, car: o };
    }
  }
  return best;
}
function gapAhead(rt, c, e) {
  if (e.q) {
    const q = e.q[c.ln];
    const i = q.indexOf(c);
    if (i >= 0 && i + 1 < q.length) {
      const near = { d: q[i + 1].s - c.s, car: q[i + 1] };
      const m = mergingAhead(e, c);
      return m && m.d < near.d ? m : near;
    }
  }
  const g = rt.graph;
  let best = mergingAhead(e, c);
  // a car from our own lane that has already turned onto another road
  if (e.q) {
    const hs = rt.res.get(e.to);
    if (hs) {
      for (const h of hs) {
        const o = h.c;
        if (o === c || h.e !== e.id || o.e === e.id || o.gh) continue;
        const oe = g.edges.get(o.e);
        if (!oe || oe.from !== e.to) continue;
        const d = e.len - c.s + o.s - 0.25 * angleIdx(e.di, oe.di) / 2;
        if (!best || d < best.d) best = { d, car: o };
      }
    }
  }
  let d = e.len - c.s;
  for (let k = 0; k < c.rt.length && d < T.ROUTE_LOOKAHEAD; k++) {
    const e2 = g.edges.get(c.rt[k]);
    if (!e2) break;
    let tail = Infinity, lead = null;
    for (const q of e2.q) if (q.length && q[0].s < tail) { tail = q[0].s; lead = q[0]; }
    if (lead) {
      // a leader that has turned off our lane is closer in a straight line than along the road
      const turn = k === 0 && !c.gh ? 0.25 * angleIdx(e.di, e2.di) / 2 : 0;
      const dd = d + tail - turn;
      if (!best || dd < best.d) best = { d: dd, car: lead };
      break;
    }
    d += e2.len;
  }
  return best;
}

function recordWait(game, c, e) {
  const dur = (game.time.step - c.et) * T.DT - e.len / e.vmax;
  const old = game.edgeWait[e.id] || 0;
  const v = Math.round((old * 0.85 + Math.max(0, dur) * 0.15) * 1000) / 1000;
  if (v < 0.02) delete game.edgeWait[e.id]; else game.edgeWait[e.id] = v;
  noteWait(game, c, e, dur);
}

function setPose(rt, c, e, nxt) {
  const s = c.s;
  if (c.gh) { c.x = e.gx + 0.5 + e.dx * s; c.y = e.gy + 0.5 + e.dy * s; }
  else { c.x = e.fx + 0.5 + e.dx * s; c.y = e.fy + 0.5 + e.dy * s; }
  let hx = e.dx, hy = e.dy;
  if (nxt && s > e.len - 0.3) {
    const t = 0.5 * (s - (e.len - 0.3)) / 0.3;
    hx = e.dx * (1 - t) + nxt.dx * t; hy = e.dy * (1 - t) + nxt.dy * t;
  } else if (s < 0.3 && (c.pdx !== e.dx || c.pdy !== e.dy)) {
    const t = 0.5 * (1 - s / 0.3);
    hx = e.dx * (1 - t) + c.pdx * t; hy = e.dy * (1 - t) + c.pdy * t;
  }
  const l = Math.hypot(hx, hy) || 1;
  c.dx = hx / l; c.dy = hy / l;
  c.layer = e.layer;
}

function moveCar(game, rt, c, arrivals) {
  const g = rt.graph, step = game.time.step, dt = T.DT;
  const e = edgeOf(rt, c);
  if (!e) return;
  const up = getRes(c, e.to);
  const nxt = !c.nr && c.rt.length ? g.edges.get(c.rt[0]) : null;
  const finalNode = !c.nr && c.rt.length === 0;
  const distZ = e.len - stopTo(e) - c.s;
  let allowed = e.vmax;
  if (up && (nxt || finalNode)) {
    const node = g.nodes.get(e.to);
    const vNode = nxt ? Math.min(e.vmax, nxt.vmax) * moveFactor(node, e.di, nxt.di) : T.ARRIVE_SPEED;
    allowed = Math.min(allowed, Math.sqrt(vNode * vNode + 2 * T.BRAKE_COMFORT * Math.max(0, distZ)));
  } else {
    allowed = Math.min(allowed, Math.sqrt(2 * T.BRAKE_COMFORT * Math.max(0, distZ)));
  }
  for (const r of c.rs) if (!c.gh && r.n === e.from && c.s < R) allowed = Math.min(allowed, r.vlim);
  const gp = gapAhead(rt, c, e);
  if (gp) {
    allowed = Math.min(allowed, Math.sqrt(2 * T.BRAKE * Math.max(0, gp.d - T.MIN_GAP)));
    if (gp.d < T.MIN_GAP + 0.3 && c.v < 0.3) c.bl.push(gp.car.id);
  }
  let vn = Math.min(allowed, c.v + T.ACCEL * dt);
  vn = Math.max(vn, c.v - T.BRAKE * dt, 0);
  let sn = c.s + (c.v + vn) / 2 * dt;
  if (gp) sn = Math.min(sn, c.s + Math.max(0, gp.d - T.HARD_GAP));
  if (!up) sn = Math.min(sn, Math.max(c.s, e.len - stopTo(e)));
  vn = (sn - c.s) / dt;
  c.braking = vn < c.v - 0.02 || vn < 0.05;
  if (vn < 0.05) { c.idle += dt; c.stopT += dt; if (c.idle > game.stats.maxIdle) game.stats.maxIdle = c.idle; }
  else c.idle = 0;
  c.v = vn;
  c.s = sn;
  if (c.s >= e.len - 1e-9 && up) {
    if (nxt) {
      if (!c.gh) {
        recordWait(game, c, e);
        const q = e.q[c.ln];
        const i = q.indexOf(c);
        if (i >= 0) q.splice(i, 1);
      }
      c.s -= e.len;
      c.pdx = e.dx; c.pdy = e.dy;
      c.rt.shift();
      c.e = nxt.id; c.gh = null; c.et = step;
      c.ln = pickLane(nxt);
      nxt.q[c.ln].unshift(c);
      const nn = c.rt.length ? g.edges.get(c.rt[0]) : null;
      setPose(rt, c, nxt, nn);
      return;
    } else if (finalNode) {
      arrivals.push(c);
      return;
    }
  }
  if (c.s > e.len) c.s = e.len;
  setPose(rt, c, e, nxt);
}

// ---------- gridlock ----------
export function gridlockCheck(game) {
  const cand = new Map();
  for (const c of game.cars) if (c.idle >= T.GRIDLOCK_LOOP_S && c.bl.length) cand.set(c.id, c);
  if (cand.size < 2) return;
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
  let counter = 0;
  const sccs = [];
  const strong = (id) => {
    index.set(id, counter); low.set(id, counter); counter++;
    stack.push(id); onStack.add(id);
    for (const b of cand.get(id).bl) {
      if (!cand.has(b)) continue;
      if (!index.has(b)) { strong(b); low.set(id, Math.min(low.get(id), low.get(b))); }
      else if (onStack.has(b)) low.set(id, Math.min(low.get(id), index.get(b)));
    }
    if (low.get(id) === index.get(id)) {
      const comp = [];
      let w;
      do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== id);
      if (comp.length > 1) sccs.push(comp);
    }
  };
  for (const id of [...cand.keys()].sort((a, b) => a - b)) if (!index.has(id)) strong(id);
  for (const comp of sccs) {
    let best = null;
    for (const id of comp) {
      const c = cand.get(id);
      if (!best || c.idle > best.idle || (c.idle === best.idle && c.id < best.id)) best = c;
    }
    best.prio = T.secs(20);
    game.stats.gridlock++;
  }
}

// ---------- the step ----------
export function trafficStep(game) {
  const rt = RT(game), g = rt.graph, step = game.time.step;
  updateLights(game, rt);
  rt.lightCnt = new Map();
  const cars = game.cars;
  for (const c of cars) {
    c.bl.length = 0;
    replanIfNeeded(game, rt, c);
  }
  // gather requests
  const reqs = new Map();
  const push = (key, rq) => { let l = reqs.get(key); if (!l) { l = []; reqs.set(key, l); } l.push(rq); };
  for (const c of cars) {
    if (c.dead || c.nr) continue;
    const e = edgeOf(rt, c);
    if (!e) continue;
    if (getRes(c, e.to)) continue;
    const distZ = e.len - stopTo(e) - c.s;
    if (distZ > 0.25 + c.v * c.v / (2 * T.BRAKE_COMFORT)) continue;
    if (e.q) {
      const q = e.q[c.ln];
      const i = q.indexOf(c);
      const lead = i >= 0 ? q[i + 1] : null;
      if (lead && !getRes(lead, e.to)) { c.bl.push(lead.id); continue; }
    }
    const nxt = c.rt.length ? g.edges.get(c.rt[0]) : null;
    const din = e.di, dout = nxt ? nxt.di : 8;
    if (!c.gh && !(c.prio > 0) && mustStop(g.nodes.get(e.to), din, dout)) {
      // stop at the line, wait STOP_DWELL_S, then ask
      if (distZ > 0.12 || c.v > T.STOP_V) { c.halt = null; continue; }
      if (c.halt == null) c.halt = step;
      if (step - c.halt < T.secs(T.STOP_DWELL_S)) continue;
    }
    if (c.ws === null) c.ws = step;
    push(e.to, { car: c, mv: din * 9 + dout, din, dout, nxt, rest: c.rt, edge: e, edgeId: e.id || null, ln: c.ln, since: c.ws, prio: c.prio > 0 });
  }
  const launches = game.launch;
  for (const L of launches) {
    const node = g.nodes.get(L.node);
    if (!node) { L.failed = true; continue; }
    let e0 = L.rt.length ? g.edges.get(L.rt[0]) : null;
    if (!e0) {
      const target = L.phase === 'out' ? workDoorKey(game, L.wid) : houseDoorKey(game, L.hid);
      const r = findRoute(game, L.node, null, target);
      if (!r || !r.length) { L.failed = true; continue; }
      L.rt = r; e0 = g.edges.get(r[0]);
    }
    if (L.ws === undefined || L.ws === null) L.ws = step;
    const fakeCar = { id: L.id, bl: [], gh: null, prio: 0 };
    L.fake = fakeCar;
    push(L.node, { car: fakeCar, mv: 8 * 9 + e0.di, din: 8, dout: e0.di, nxt: e0, rest: L.rt, edge: null, edgeId: null, since: L.ws, prio: false, launch: L });
  }
  const newCars = [];
  for (const key of [...reqs.keys()].sort()) arbitrate(game, rt, key, reqs.get(key), newCars);
  // launch bookkeeping
  if (launches.length) {
    const rest = [];
    for (const L of launches) {
      delete L.fake;
      if (L.done) continue;
      if (L.failed) { onLaunchFail(game, L); continue; }
      rest.push(L);
    }
    game.launch = rest;
  }
  // move
  const arrivals = [];
  for (const c of cars) if (!c.dead) moveCar(game, rt, c, arrivals);
  for (const c of arrivals) {
    const e = edgeOf(rt, c);
    if (e && e.q) { const q = e.q[c.ln]; const i = q.indexOf(c); if (i >= 0) q.splice(i, 1); }
    for (const r of c.rs.slice()) dropRes(rt, c, r);
    c.dead = true;
    onArrive(game, c);
  }
  // release crossings the car has cleared
  for (const c of cars) {
    if (c.dead) continue;
    const e = edgeOf(rt, c);
    if (!e) continue;
    for (const r of c.rs.slice()) {
      if (r.n === e.to) continue;
      if (!c.gh && r.n === e.from) {
        // released once clear, or once at this lane's stop line when that sits a
        // hair inside the crossing behind (short lanes into a merge, tunnel ramps)
        // and the car really has to stop there; one already let through the next
        // crossing keeps this one until it is clear of it (B-3)
        const early = !getRes(c, e.to) && c.s >= e.len - stopTo(e) - 1e-6;
        if ((c.s >= clearFrom(e) - 1e-6 || early) && step >= r.hold) dropRes(rt, c, r);
      } else dropRes(rt, c, r);
    }
  }
  for (const c of cars) if (c.dead) { const e = edgeOf(rt, c); if (e && e.q) { const q = e.q[c.ln]; const i = q.indexOf(c); if (i >= 0) q.splice(i, 1); } }
  if (newCars.length) game.cars = game.cars.concat(newCars).sort((a, b) => a.id - b.id);
  if (arrivals.length || cars.some((c) => c.dead)) game.cars = game.cars.filter((c) => !c.dead);
  if (step % T.GRIDLOCK_EVERY === 0) gridlockCheck(game);
}

// ---------- where to draw a car (drawing only; the sim keeps straight paths) ----------
// Through a turn a car follows the curve render.js draws a bend with: a
// quadratic from the middle of the edge in, bent at the tile centre, to the
// middle of the edge out. The renderer offsets it into the lane, so the car
// keeps to its side of the road instead of pivoting on the tile centre.
// Returns { x, y, dx, dy } on the road's centre line, or null for the plain pose.
const isRoad = (e) => e && e.kind === 'link' && e.layer === 'surface';
export function drawPose(game, c) {
  if (c.gh) return null;
  const g = RT(game).graph, e = g && g.edges.get(c.e);
  if (!isRoad(e)) return null;
  let pin, hin, pout, hout, nx, ny, u;
  if (c.s > e.len / 2) {
    const nxt = c.rt.length ? g.edges.get(c.rt[0]) : null;
    if (!isRoad(nxt)) return null;
    pin = [e.dx, e.dy]; hin = e.len / 2; pout = [nxt.dx, nxt.dy]; hout = nxt.len / 2;
    nx = e.fx + 0.5 + e.dx * e.len; ny = e.fy + 0.5 + e.dy * e.len; u = c.s - hin;
  } else {
    if (c.pdx === e.dx && c.pdy === e.dy) return null;
    const n = g.nodes.get(e.from);
    const prev = n && n.in.find((x) => isRoad(x) && Math.abs(x.dx - c.pdx) < 1e-9 && Math.abs(x.dy - c.pdy) < 1e-9);
    if (!prev) return null;
    pin = [prev.dx, prev.dy]; hin = prev.len / 2; pout = [e.dx, e.dy]; hout = e.len / 2;
    nx = e.fx + 0.5; ny = e.fy + 0.5; u = hin + c.s;
  }
  if (pin[0] * pout[0] + pin[1] * pout[1] < -0.9) return null; // a U-turn: no curve to follow
  const t = Math.max(0, Math.min(1, u / (hin + hout))), v = 1 - t;
  const ax = -pin[0] * hin, ay = -pin[1] * hin, bx = pout[0] * hout, by = pout[1] * hout; // ends, from the tile centre
  const hx = v * pin[0] * hin + t * pout[0] * hout, hy = v * pin[1] * hin + t * pout[1] * hout;
  const l = Math.hypot(hx, hy) || 1;
  return { x: nx + v * v * ax + t * t * bx, y: ny + v * v * ay + t * t * by, dx: hx / l, dy: hy / l };
}

// ---------- checks used by tests and the headless runner ----------
function lanePos(rt, c) {
  const e = edgeOf(rt, c);
  const g = rt.graph;
  if (c.gh) return [c.x, c.y];
  for (const r of c.rs) {
    if (r.n === e.from && c.s <= T.ZONE_R) {
      const n = g.nodes.get(r.n);
      if (n) { const p = movePoint(r.m, c.s); return [n.x + 0.5 + p[0], n.y + 0.5 + p[1]]; }
    }
    if (r.n === e.to && e.len - c.s <= T.ZONE_R) {
      const n = g.nodes.get(r.n);
      if (n) { const p = movePoint(r.m, -(e.len - c.s)); return [n.x + 0.5 + p[0], n.y + 0.5 + p[1]]; }
    }
  }
  // highways have two lanes each way: the outer lane sits further from the centre
  const off = e.layer === 'highway' && c.ln ? T.LANE_OFFSET + 0.22 : T.LANE_OFFSET;
  return [e.fx + 0.5 + e.dx * c.s - e.dy * off, e.fy + 0.5 + e.dy * c.s + e.dx * off];
}

export function auditCars(game) {
  const rt = RT(game);
  const g = rt.graph;
  const out = { overlaps: 0, nan: 0, maxIdle: 0 };
  const cells = new Map();
  const list = [];
  for (const c of game.cars) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.dx) || !Number.isFinite(c.dy) || !Number.isFinite(c.v)) out.nan++;
    if (c.idle > out.maxIdle) out.maxIdle = c.idle;
    if (c.gh) continue;
    const e = g.edges.get(c.e);
    if (!e) continue;
    const [px, py] = lanePos(rt, c);
    let layer = e.layer;
    // Two highways that cross are a flyover, two tunnels that cross are at
    // different depths: each highway and each tunnel is its own level.
    if ((layer === 'highway' || layer === 'tunnel') && e.kind === 'main') {
      const m = /^([HT])(\d+)/.exec(String(c.e));
      if (m) layer = layer + m[2];
    }
    if (e.kind === 'ramp') {
      const surfaceEnd = g.nodes.get(e.from).layer === 'surface';
      const near = surfaceEnd ? c.s < 0.6 : e.len - c.s < 0.6;
      if (near) layer = 'surface';
    }
    const rec = { c, px, py, layer };
    list.push(rec);
    const k = Math.floor(px) + ',' + Math.floor(py);
    let l = cells.get(k); if (!l) { l = []; cells.set(k, l); }
    l.push(rec);
  }
  for (const a of list) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = cells.get((Math.floor(a.px) + dx) + ',' + (Math.floor(a.py) + dy));
      if (!l) continue;
      for (const b of l) {
        if (b.c.id <= a.c.id || a.layer !== b.layer) continue;
        let hit = false;
        if (a.c.e === b.c.e && a.c.ln === b.c.ln) hit = Math.abs(a.c.s - b.c.s) < T.HARD_GAP - 0.02;
        else {
          // At a 45-degree join two lanes cross at a shallow angle; cars may pass
          // 0.12 apart there (a car is ~0.13 wide), never closer. Elsewhere 0.16.
          const ea = g.edges.get(a.c.e), eb = g.edges.get(b.c.e);
          const atMerge = [ea.from, ea.to, eb.from, eb.to].some((k) => (g.nodes.get(k) || {}).mp);
          hit = Math.hypot(a.px - b.px, a.py - b.py) < (atMerge ? 0.12 : 0.16);
        }
        if (hit) { out.overlaps++; (out.pairs || (out.pairs = [])).push([a, b]); }
      }
    }
  }
  return out;
}
