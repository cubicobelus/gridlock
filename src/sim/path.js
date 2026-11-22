// Route finding over the lane graph: shortest expected travel time (A*), using lane length,
// speed, turn slow-downs, lights and the recent average wait on each lane.
import * as T from '../tuning.js';
import { RT } from './world.js';
import { moveFactor, angleIdx } from './roads.js';

class Heap {
  constructor() { this.a = []; }
  push(item) {
    const a = this.a; a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(a[i], a[p])) { [a[i], a[p]] = [a[p], a[i]]; i = p; } else break;
    }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && less(a[l], a[m])) m = l;
        if (r < a.length && less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}
function less(x, y) { return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]); }

// Can a car go from edge e1 into edge e2 at their shared node?
export function transitionOK(node, e1, e2) {
  if (e1.kind === 'ramp' || e2.kind === 'ramp') return true;
  if (node.round) return true;
  const d = angleIdx(e1.di, e2.di);
  // at a merge (two arms 45 degrees apart) a car may double back between those
  // two arms: a slow turn that blocks the whole crossing while it is made
  return d <= 2 || (d === 3 && !!node.mp);
}

export function edgeCost(game, e) {
  const w = game.waitSnap[e.id] || 0;
  return e.len / e.vmax + w;
}

function transCost(game, node, e1, e2) {
  let c = 0;
  const f = moveFactor(node, e1.di, e2.di);
  const v = Math.min(e1.vmax, e2.vmax);
  c += (1 / f - 1) * 0.5;
  if (node.round) c += T.ROUNDABOUT_COST_S;
  else if (node.light) c += T.LIGHT_COST_S;
  else if (node.in.length > 2) c += T.CROSSING_COST_S;
  void v;
  return c;
}

// Returns an array of edge ids from fromNode to toNode, or null. inEdgeId limits the first turn.
export function findRoute(game, fromNode, inEdgeId, toNode) {
  const rt = RT(game);
  const g = rt.graph;
  if (!g.nodes.has(fromNode) || !g.nodes.has(toNode)) return null;
  if (fromNode === toNode) return [];
  const ckey = fromNode + '|' + (inEdgeId || '') + '|' + toNode;
  if (rt.cacheVer !== rt.graphVer * 100000 + Math.floor(game.time.step / T.WAIT_SNAP_EVERY)) {
    rt.routeCache.clear();
    rt.cacheVer = rt.graphVer * 100000 + Math.floor(game.time.step / T.WAIT_SNAP_EVERY);
  }
  if (rt.routeCache.has(ckey)) { const r = rt.routeCache.get(ckey); return r ? r.slice() : null; }
  const inEdge = inEdgeId ? g.edges.get(inEdgeId) : null;
  const target = g.nodes.get(toNode);
  const vh = g.hasHighway ? T.V_HIGHWAY : T.V_ROAD;
  const h = (n) => Math.hypot(n.x - target.x, n.y - target.y) / vh;
  const dist = new Map(), prev = new Map();
  const heap = new Heap();
  let ctr = 0;
  const start = g.nodes.get(fromNode);
  for (const e of start.out) {
    if (inEdge && !transitionOK(start, inEdge, e)) continue;
    const c = edgeCost(game, e) + (inEdge ? transCost(game, start, inEdge, e) : 0);
    dist.set(e.id, c); prev.set(e.id, null);
    heap.push([c + h(g.nodes.get(e.to)), ctr++, e.id, c]);
  }
  let found = null;
  while (heap.size) {
    const [, , id, c] = heap.pop();
    if (c > dist.get(id) + 1e-9) continue;
    const e = g.edges.get(id);
    if (e.to === toNode) { found = id; break; }
    const node = g.nodes.get(e.to);
    for (const e2 of node.out) {
      if (!transitionOK(node, e, e2)) continue;
      const c2 = c + edgeCost(game, e2) + transCost(game, node, e, e2);
      const old = dist.get(e2.id);
      if (old === undefined || c2 < old - 1e-9) {
        dist.set(e2.id, c2); prev.set(e2.id, id);
        heap.push([c2 + h(g.nodes.get(e2.to)), ctr++, e2.id, c2]);
      }
    }
  }
  let route = null;
  if (found) {
    route = [];
    for (let id = found; id; id = prev.get(id)) route.push(id);
    route.reverse();
  }
  rt.routeCache.set(ckey, route);
  return route ? route.slice() : null;
}
