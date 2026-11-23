// Workplace demand, rings, trips, houses and their cars, score.
import * as T from '../tuning.js';
import { RT, tkey, doorTile } from './world.js';
import { findRoute } from './path.js';
import { noteTrip } from './insight.js';

export function houseDoorKey(game, hid) {
  const h = RT(game).byId.get(hid);
  const [x, y] = doorTile(h);
  return tkey(x, y);
}
export function workDoorKey(game, wid) {
  const w = RT(game).byId.get(wid);
  const [x, y] = doorTile(w);
  return tkey(x, y);
}

export function demandLoad(game) {
  const day = game.time.day;
  return Math.min(T.DEMAND_LOAD_MAX, T.DEMAND_LOAD_BASE + T.DEMAND_LOAD_PER_DAY * (day - 1));
}

// Ideal round trip for one house serving this workplace: stay + rest + there
// and back along a straight line at full road speed, averaged over the
// houses of its colour. Demand is set against this, so a load of 1 is exactly
// what a perfect network could carry; a slower network falls behind sooner.
// Derived from buildings only (cached in runtime data, never saved).
export function idealCycle(game, w) {
  const rt = RT(game);
  const ver = game.houses.length * 1000 + game.works.length;
  if (rt.icVer !== ver) { rt.ic = new Map(); rt.icVer = ver; }
  let v = rt.ic.get(w.id);
  if (v === undefined) {
    const hs = rt.housesByColour.get(w.colour) || [];
    const [wx, wy] = doorTile(w);
    let sum = 0;
    for (const h of hs) { const [hx, hy] = doorTile(h); sum += Math.hypot(hx - wx, hy - wy); }
    const trip = hs.length ? (sum / hs.length) * T.IDEAL_DETOUR / T.V_ROAD + T.IDEAL_OVERHEAD_S : 0;
    v = T.STAY_S + T.REST_S + 2 * trip;
    rt.ic.set(w.id, v);
  }
  return v;
}

// demand rate of one workplace in trips per second
export function demandRate(game, w) {
  const rt = RT(game);
  const H = (rt.housesByColour.get(w.colour) || []).length;
  const W = (rt.worksByColour.get(w.colour) || []).length || 1;
  const up = w.tier === 2;
  const cap = 1 / (up ? T.DEMAND_EVERY_UPGRADED_S : T.DEMAND_EVERY_S);
  const sup = demandLoad(game) * (H / W) / idealCycle(game, w) * (up ? T.UPGRADED_BOOST : 1);
  if (game.opts.flood) return 0.5;
  const mult = game.time.day <= game.boostUntil ? T.DOWNSIDE_A_DEMAND : 1;
  return Math.min(cap, sup) * mult;
}

export function ringStep(game, w, dt) {
  const extra = w.demand - T.GRACE;
  if (extra > 0) w.ring += T.RING_FILL_PER_S * extra * dt;
  else w.ring -= T.RING_DRAIN_PER_S * dt;
  if (w.ring < 0) w.ring = 0;
  if (w.ring > 1) w.ring = 1;
}

function gameOver(game, w) {
  if (game.over) return;
  game.over = { day: game.time.day, score: game.score, workId: w.id };
  game.events.push({ type: 'over' });
}

export function demandStep(game) {
  const rt = RT(game), step = game.time.step, dt = T.DT;
  for (const w of game.works) {
    if (step - w.born >= T.secs(T.NEW_WORK_DELAY_S)) w.dAcc += demandRate(game, w) * dt;
    while (w.dAcc >= 1) { w.dAcc -= 1; w.demand++; }
    const before = w.ring;
    ringStep(game, w, dt);
    if (w.ring >= T.WARN2 && before < T.WARN2 && w.warn < 2) { w.warn = 2; game.events.push({ type: 'warn', workId: w.id, level: 2 }); }
    else if (w.ring >= T.WARN1 && before < T.WARN1 && w.warn < 1) { w.warn = 1; game.events.push({ type: 'warn', workId: w.id, level: 1 }); }
    if (w.ring < T.WARN1 - 0.05) w.warn = 0;
    else if (w.ring < T.WARN2 - 0.05 && w.warn > 1) w.warn = 1;
    if (w.ring >= 1 && !game.opts.noOver) { gameOver(game, w); if (game.over) return; }
  }
  const g = rt.graph;
  for (const h of game.houses) {
    const car = h.car;
    if ((step + h.id) % T.DISPATCH_EVERY !== 0) continue;
    if (car.st === 'home') {
      if (step >= car.t) tryDispatch(game, rt, g, h);
    } else if (car.st === 'stay') {
      if (step >= car.t) tryBack(game, rt, g, h);
    }
  }
}

function tryDispatch(game, rt, g, h) {
  const step = game.time.step;
  const hk = houseDoorKey(game, h.id);
  const hn = g.nodes.get(hk);
  if (!hn) return;
  const hc = g.comp.get(hk);
  const [hx, hy] = doorTile(h);
  let best = null, bestV = -Infinity;
  for (const w of rt.worksByColour.get(h.colour) || []) {
    if (w.demand < 1) continue;
    const wk = workDoorKey(game, w.id);
    if (!g.nodes.has(wk) || g.comp.get(wk) !== hc || wk === hk) continue;
    const [wx, wy] = doorTile(w);
    const dist = Math.hypot(wx - hx, wy - hy);
    const v = w.demand / (1 + dist / T.V_ROAD / 10);
    if (v > bestV + 1e-9) { bestV = v; best = w; }
  }
  if (!best) return;
  const wk = workDoorKey(game, best.id);
  const route = findRoute(game, hk, null, wk);
  if (!route || !route.length) { h.car.t = step + 40; return; }
  const [wx, wy] = doorTile(best);
  // same "very good trip" as idealCycle: a trip this fast scores 1
  const ideal = Math.max(1, Math.hypot(wx - hx, wy - hy)) * T.IDEAL_DETOUR / T.V_ROAD + T.IDEAL_OVERHEAD_S;
  best.demand -= 1;
  h.car.st = 'launch'; h.car.w = best.id;
  game.launch.push({ id: h.id, colour: h.colour, hid: h.id, wid: best.id, phase: 'out', node: hk, rt: route, t0: step, ideal, ws: null });
}

function tryBack(game, rt, g, h) {
  const step = game.time.step;
  const w = rt.byId.get(h.car.w);
  const wk = workDoorKey(game, w.id), hk = houseDoorKey(game, h.id);
  const route = g.nodes.has(wk) && g.nodes.has(hk) ? findRoute(game, wk, null, hk) : null;
  if (!route || !route.length) { h.car.t = step + 20; return; }
  h.car.st = 'launchB';
  game.launch.push({ id: h.id, colour: h.colour, hid: h.id, wid: w.id, phase: 'back', node: wk, rt: route, t0: step, ideal: 0, ws: null });
}

export function onLaunched(game, L) {
  const h = RT(game).byId.get(L.hid);
  if (h) h.car.st = L.phase === 'out' ? 'out' : 'back';
}

export function onLaunchFail(game, L) {
  const rt = RT(game), step = game.time.step;
  const h = rt.byId.get(L.hid);
  if (L.phase === 'out') {
    const w = rt.byId.get(L.wid);
    if (w) w.demand += 1;
    if (h) { h.car.st = 'home'; h.car.t = step + 40; }
  } else if (h) { h.car.st = 'stay'; h.car.t = step + 40; }
}

export function onStrand(game, c) {
  const rt = RT(game), step = game.time.step;
  const h = rt.byId.get(c.hid);
  if (c.phase === 'out') {
    const w = rt.byId.get(c.wid);
    if (w) w.demand += 1;
  }
  if (h) { h.car.st = 'home'; h.car.t = step + T.secs(T.REST_S); }
}

export function onArrive(game, c) {
  const rt = RT(game), step = game.time.step;
  const h = rt.byId.get(c.hid);
  if (c.phase === 'out') {
    const w = rt.byId.get(c.wid);
    const dur = Math.max(0.05, (step - c.t0) * T.DT);
    game.trips++;
    w.trips++;
    game.score += Math.min(1, c.ideal / dur);
    noteTrip(game, c, dur);
    game.tripSum = (game.tripSum || 0) + dur;
    const n = Math.min(game.trips, T.COMMUTE_EMA);
    game.avgCommute = game.avgCommute + (dur - game.avgCommute) / n;
    game.events.push({ type: 'arrive', colour: c.colour, workId: w.id });
    if (w.tier === 1 && w.trips >= T.UPGRADE_TRIPS) { w.tier = 2; game.events.push({ type: 'upgrade', workId: w.id }); }
    h.car = { st: 'stay', t: step + T.secs(T.STAY_S), w: w.id };
  } else {
    h.car = { st: 'home', t: step + T.secs(T.REST_S), w: null };
  }
}
