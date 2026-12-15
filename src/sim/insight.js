// Read-only traffic insight for the player: where cars lose time, how each
// workplace's trips are going, and why a run ended. Kept in runtime data only
// (never saved, never read by the sim), so it cannot change how a run plays.
import * as T from '../tuning.js';
import { RT, tkey, doorTile } from './world.js';
import { askEvery } from './asks.js';

const FADE_S = 20;        // a jam shown on the map fades this long after cars stop waiting there
const BLAME_S = 60;       // waiting counted against a workplace fades over about a minute
const JAM_FROM_S = 1;     // excess seconds on one lane before it shows at all
const JAM_FULL_S = 6;     // excess seconds for full red

function store(game) {
  const rt = RT(game);
  if (!rt.insight) rt.insight = { jam: new Map(), blame: new Map(), trips: new Map(), house: new Map() };
  return rt.insight;
}

// a car left lane e after waiting dur seconds more than a free run would take
export function noteWait(game, c, e, dur) {
  if (!(dur > 0.05)) return;
  const s = store(game), step = game.time.step;
  const j = s.jam.get(e.id);
  if (j) { j.v = j.v * 0.8 + dur * 0.2; j.at = step; } else s.jam.set(e.id, { v: dur, at: step });
  if (c.wid == null) return;
  let m = s.blame.get(c.wid);
  if (!m) { m = new Map(); s.blame.set(c.wid, m); }
  const b = m.get(e.id);
  if (b) { b.v = b.v * Math.exp(-(step - b.at) * T.DT / BLAME_S) + dur; b.at = step; } else m.set(e.id, { v: dur, at: step });
}

// a commuter reached work after dur seconds; ideal is the very good trip time
export function noteTrip(game, c, dur) {
  const s = store(game);
  s.house.set(c.hid, { dur, ideal: c.ideal, wid: c.wid });
  const t = s.trips.get(c.wid);
  if (!t) s.trips.set(c.wid, { n: 1, dur, ideal: c.ideal });
  else { const k = Math.min(t.n + 1, 10); t.n++; t.dur += (dur - t.dur) / k; t.ideal += (c.ideal - t.ideal) / k; }
}

function liveWaits(game) {
  // cars still on a lane: how far behind a free run they are right now
  const rt = RT(game), g = rt.graph, step = game.time.step, out = [];
  if (!g) return out;
  for (const c of game.cars) {
    if (c.gh || c.et == null) continue;
    const e = g.edges.get(c.e);
    if (!e) continue;
    const late = (step - c.et) * T.DT - c.s / e.vmax;
    if (late > JAM_FROM_S) out.push([e, late, c]);
  }
  return out;
}

// Lanes where cars lose time, for the map: [{ e, level 0..1 }]
export function jams(game) {
  const s = store(game), rt = RT(game), g = rt.graph, step = game.time.step;
  if (!g) return [];
  const worst = new Map();
  for (const [id, j] of s.jam) {
    const age = (step - j.at) * T.DT;
    if (age > FADE_S * 3) { s.jam.delete(id); continue; }
    const v = j.v * Math.max(0, 1 - age / FADE_S);
    if (v > JAM_FROM_S) worst.set(id, v);
  }
  for (const [e, late] of liveWaits(game)) if (late > (worst.get(e.id) || 0)) worst.set(e.id, late);
  const out = [];
  for (const [id, v] of worst) {
    const e = g.edges.get(id);
    if (e) out.push({ e, level: Math.min(1, (v - JAM_FROM_S) / (JAM_FULL_S - JAM_FROM_S)) });
  }
  return out;
}

function connectedHouses(game, w) {
  const rt = RT(game), g = rt.graph;
  const hs = rt.housesByColour.get(w.colour) || [];
  const compOf = (b) => { const k = tkey(...doorTile(b)); return g && g.nodes.has(k) ? g.comp.get(k) : null; };
  const wc = compOf(w);
  // road networks that reach any workplace of this colour (a commuter may work at any of them)
  const any = new Set((rt.worksByColour.get(w.colour) || []).map(compOf).filter((c) => c != null));
  return hs.map(h => {
    const hc = compOf(h), road = hc != null;
    return { h, road, ok: wc != null && hc === wc, other: road && hc !== wc && any.has(hc) };
  });
}

// Cars on their way to each workplace (driving, or about to leave home): workplace id -> count.
export function onTheWay(game) {
  const out = new Map();
  const add = (wid) => out.set(wid, (out.get(wid) || 0) + 1);
  for (const c of game.cars) if (c.phase === 'out' && c.wid != null) add(c.wid);
  for (const L of game.launch || []) if (L.phase === 'out' && L.wid != null) add(L.wid);
  return out;
}

// What the player sees when pointing at a house: where its car is, the
// workplace it goes to (this trip's, else its last trip's, else the nearest
// one its roads reach) and how its last trip there went.
export function houseInfo(game, hid) {
  const rt = RT(game), h = rt.byId.get(hid);
  if (!h || !game.houses.includes(h)) return null;
  const g = rt.graph, s = store(game), last = s.house.get(h.id) || null;
  const compOf = (b) => { const k = tkey(...doorTile(b)); return g && g.nodes.has(k) ? g.comp.get(k) : null; };
  const hc = compOf(h), road = hc != null;
  const works = rt.worksByColour.get(h.colour) || [];
  const reach = road ? works.filter((w) => compOf(w) === hc) : [];
  const [hx, hy] = doorTile(h);
  const far = (w) => { const [x, y] = doorTile(w); return Math.hypot(x - hx, y - hy); };
  const near = reach.slice().sort((a, b) => far(a) - far(b))[0] || null;
  const byId = (id) => (id == null ? null : works.find((w) => w.id === id) || null);
  const w = byId(h.car.w) || (last && byId(last.wid)) || near;
  const st = h.car.st;
  const where = st === 'launch' || st === 'out' ? 'out' : st === 'stay' ? 'work' : st === 'launchB' || st === 'back' ? 'back' : 'home';
  return {
    id: h.id, colour: h.colour, x: h.x, y: h.y, road, where,
    work: w ? { id: w.id, x: w.x, y: w.y, ok: reach.includes(w) } : null,
    dur: last && w && last.wid === w.id ? last.dur : null, ideal: last && w && last.wid === w.id ? last.ideal : null,
  };
}

// What the player sees when pointing at a workplace.
export function workInfo(game, wid) {
  const rt = RT(game), w = rt.byId.get(wid);
  if (!w || !game.works.includes(w)) return null;
  const s = store(game), t = s.trips.get(w.id) || null;
  const houses = connectedHouses(game, w).map(({ h, ok, road, other }) => {
    const ht = s.house.get(h.id);
    const ratio = ht && ht.wid === w.id ? ht.dur / Math.max(0.5, ht.ideal) : null;
    return { x: h.x, y: h.y, ok, road, other, ratio };
  });
  return {
    id: w.id, colour: w.colour, x: w.x, y: w.y, waiting: Math.max(0, w.demand | 0), way: onTheWay(game).get(w.id) || 0, stored: w.store || 0, storeMax: T.STORE_MAX, every: askEvery(game, w), trips: w.trips,
    avg: t ? t.dur : null, ideal: t ? t.ideal : null, houses,
    unconnected: houses.filter(h => !h.ok && !h.other).length, // can reach no workplace of their colour
    noRoad: houses.filter(h => !h.road).length,                 // nothing at the door yet
    apart: houses.filter(h => h.road && !h.ok && !h.other).length, // on roads that reach no workplace of their colour
    elsewhere: houses.filter(h => h.other).length,              // fine: they work at another one of this colour
  };
}

// Why the run ended, in words, and the spot to look at.
export function lossReason(game, wid) {
  const rt = RT(game), w = rt.byId.get(wid);
  if (!w) return { text: '', spot: null };
  const s = store(game), step = game.time.step;
  const hs = connectedHouses(game, w);
  const off = hs.filter(x => !x.ok && !x.other); // can reach no workplace of their colour
  if (hs.length && off.length / hs.length >= 0.25) {
    const [wx, wy] = doorTile(w);
    let best = null, bd = Infinity;
    for (const { h } of off) { const d = Math.hypot(h.x - wx, h.y - wy); if (d < bd) { bd = d; best = h; } }
    return {
      kind: 'unconnected',
      text: off.length === hs.length
        ? `No road joined it to any of its ${hs.length} houses, so no trips could start.`
        : `${off.length} of its ${hs.length} houses had no road to it, so their trips never started.`,
      spot: best ? [best.x, best.y] : null,
    };
  }
  // where its commuters lost the most time lately (finished waits plus cars still stuck)
  const g = rt.graph, blame = new Map();
  for (const [id, b] of s.blame.get(w.id) || []) blame.set(id, b.v * Math.exp(-(step - b.at) * T.DT / BLAME_S));
  for (const [e, late, c] of liveWaits(game)) if (c.wid === w.id) blame.set(e.id, (blame.get(e.id) || 0) + late);
  let worst = null, wv = 0, total = 0;
  for (const [id, v] of blame) { total += v; if (v > wv) { wv = v; worst = id; } }
  const e = worst && g ? g.edges.get(worst) : null;
  if (e && wv >= 10) {
    const n = g.nodes.get(e.to);
    return {
      kind: 'jam',
      text: `Its commuters lost about ${Math.round(wv)} s waiting in a jam here in the last minute${total > wv * 1.5 ? ', and more at other crossings' : ''}.`,
      spot: n ? [n.x, n.y] : [e.fx, e.fy],
    };
  }
  const t = s.trips.get(w.id);
  if (t && t.dur > t.ideal * 1.5) {
    return {
      kind: 'slow',
      text: `Its trips took ${Math.round(t.dur)} s on average, ${(t.dur / t.ideal).toFixed(1)}x a good route. Shorter, straighter roads would get them there faster.`,
      spot: null,
    };
  }
  return {
    kind: 'busy',
    text: `More trips were asked for than its roads could carry: ${Math.max(0, w.demand | 0)} were waiting. A second route or a faster road would help.`,
    spot: null,
  };
}
