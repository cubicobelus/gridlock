// Pointer input: drawing, erasing, tool previews, camera pan and zoom, undo history.
// hooks: gesture(), active() -> bool, build(kind), tip(text|null, sx, sy), changed()
import { doorTile } from '../sim/world.js';

const key = t => t[0] + ',' + t[1];
const sign = Math.sign;

export function snapStep(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  let sx = sign(dx), sy = sign(dy);
  if (ax >= 2 * ay) sy = 0; else if (ay >= 2 * ax) sx = 0;
  return [sx, sy];
}

export function createInput({ canvas, cam, sim, getGame, hooks }) {
  const S = {
    tool: 'road', ptrs: new Map(), stroke: null, pan: null, gesture: null, preview: null,
    space: false, spaceUsed: false, history: [], mouse: [0, 0], hasMouse: false, tipTimer: 0,
  };

  const inMap = (g, t) => t[0] >= 0 && t[1] >= 0 && t[0] < g.map.w && t[1] < g.map.h;
  function hasRoad(g, t) {
    for (const l of g.links) if ((l.a[0] === t[0] && l.a[1] === t[1]) || (l.b[0] === t[0] && l.b[1] === t[1])) return true;
    for (const l of g.tunnels) if ((l.a[0] === t[0] && l.a[1] === t[1]) || (l.b[0] === t[0] && l.b[1] === t[1])) return true;
    for (const l of g.highways) if ((l.a[0] === t[0] && l.a[1] === t[1]) || (l.b[0] === t[0] && l.b[1] === t[1])) return true;
    return false;
  }
  function eraseTarget(g, t) {
    if (hasRoad(g, t)) return t;
    for (const l of g.lights) if (l.x === t[0] && l.y === t[1]) return t;
    for (const l of g.signs || []) if (l.x === t[0] && l.y === t[1]) return t;
    for (const r of g.roundabouts) if (Math.abs(r.x - t[0]) <= 1 && Math.abs(r.y - t[1]) <= 1) return [r.x, r.y];
    return null;
  }
  function buildingOn(g, t) {
    for (const h of g.houses) if (h.x === t[0] && h.y === t[1]) return h;
    for (const w of g.works) if (t[0] >= w.x && t[0] < w.x + 2 && t[1] >= w.y && t[1] < w.y + 2) return w;
    return null;
  }
  const buildingAt = (g, t) => !!buildingOn(g, t);
  // A road stroke that starts on a house or workplace starts at its door, the
  // tile its driveway joins (no road can be laid on the building itself).
  function roadStart(g, t) {
    const b = buildingOn(g, t);
    return b ? doorTile(b) : t;
  }
  function roadCheck(g, t) {
    if (!inMap(g, t)) return { ok: false, reason: 'Out of bounds' };
    const c = g.map.terrain[t[1]][t[0]];
    if (c !== '.' && c !== 'p') return { ok: false, reason: "Can't build here" };
    if (buildingAt(g, t)) return { ok: false, reason: 'Building in the way' };
    if (!hasRoad(g, t) && g.inventory.road <= 0) return { ok: false, reason: 'No road left' };
    return { ok: true };
  }

  function showTip(text, sx, sy, ms = 1600) {
    hooks.tip(text, sx, sy); clearTimeout(S.tipTimer);
    if (text && ms) S.tipTimer = setTimeout(() => hooks.tip(null), ms);
  }
  function localPos(e) { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  // ----- line tools (bridge, tunnel, highway) -----
  function snapEnd(g, a, t) {
    const dx = t[0] - a[0], dy = t[1] - a[1];
    if (!dx && !dy) return a;
    if (S.tool === 'highway') return inMap(g, t) ? t : a; // highways run at any angle
    const [sx, sy] = snapStep(dx, dy), n = Math.max(Math.abs(dx), Math.abs(dy));
    let b = [a[0] + sx * n, a[1] + sy * n];
    while (!inMap(g, b) && n > 0) { b = [b[0] - sx, b[1] - sy]; }
    return b;
  }
  function lineAction(tool, a, b) {
    const dx = sign(b[0] - a[0]), dy = sign(b[1] - a[1]), n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    if (tool === 'bridge') { const path = []; for (let i = 0; i <= n; i++) path.push([a[0] + dx * i, a[1] + dy * i]); return { type: 'bridge', path }; }
    return { type: tool, a, b };
  }

  function setPreview(g, t, sx, sy) {
    if (!g || !t || !inMap(g, t)) { S.preview = null; return; }
    const tool = S.tool, st = S.stroke;
    if (st && st.kind === 'line') {
      const b = snapEnd(g, st.a, t); st.b = b;
      if (b[0] === st.a[0] && b[1] === st.a[1]) { S.preview = { tool, cells: [st.a], ok: true }; return; }
      const act = lineAction(tool, st.a, b), res = sim.canAct(g, act);
      const cells = tool === 'bridge' ? act.path : [st.a, b];
      S.preview = { tool, cells, line: [st.a, b], ok: res.ok }; st.res = res;
      showTip(res.ok ? null : res.reason, sx, sy, 0);
      return;
    }
    if (tool === 'road') {
      // hovering a building shows its door, where a stroke started there begins
      const c = st ? t : roadStart(g, t), res = roadCheck(g, c); S.preview = { tool, cells: [c], ok: res.ok };
      if (!st) showTip(res.ok ? null : res.reason, sx, sy, 0);
    } else if (tool === 'erase') {
      S.preview = { tool, cells: [t], ok: true }; showTip(null);
    } else if (tool === 'light' || tool === 'roundabout' || tool === 'sign') {
      const res = sim.canAct(g, { type: tool, tile: t }); S.preview = { tool, cells: [t], ok: res.ok };
      showTip(res.ok ? null : res.reason, sx, sy, 0);
    } else if (PAINT[tool]) {
      const ok = g.links.some(l => l.kind === 'road' && ((l.a[0] === t[0] && l.a[1] === t[1]) || (l.b[0] === t[0] && l.b[1] === t[1])));
      S.preview = { tool, cells: [t], ok };
      if (!st) showTip(ok ? null : 'Drag along a road', sx, sy, 0);
    } else { S.preview = { tool, cells: [t], ok: true }; showTip(null); }
  }

  // ----- road stroke -----
  // The road follows the cursor tile by tile: whenever the cursor is a quarter
  // tile into a neighbour, step there (straight when one axis clearly leads,
  // else diagonal). No direction locking, so curves and corners draw freely.
  function tryLink(g, st, next, sx, sy) {
    const fk = key(st.last) + '>' + key(next);
    if (st.failKey === fk) return false;
    const newA = !hasRoad(g, st.last), newB = !hasRoad(g, next);
    const res = sim.act(g, { type: 'road', from: st.last, to: next });
    if (!res.ok && res.reason !== 'Already a road') { st.failKey = fk; st.failReason = res.reason; return false; }
    st.failKey = null;
    if (newA && !st.tiles.some(q => key(q) === key(st.last))) st.tiles.push(st.last);
    if (newB && !st.tiles.some(q => key(q) === key(next))) st.tiles.push(next);
    st.last = next; st.did = true;
    if (res.ok) { hooks.build('tick'); hooks.changed(); }
    return true;
  }
  const RING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  // Snap (2026-11-24): while the mouse keeps heading within SNAP_DEG of straight
  // or 45 degrees, the road locks onto that line and is laid along it, however
  // the hand wobbles. Straying LOCK_OFF tiles off the line, or going back,
  // drops the lock and the road follows the cursor freely again.
  const SNAP_DEG = 15, HEAD_LEN = 1.2, LOCK_OFF = 1.0;
  function nearestDir(vx, vy) {
    const a = Math.atan2(vy, vx), k = Math.round(a / (Math.PI / 4));
    return { d: [Math.round(Math.cos(k * Math.PI / 4)), Math.round(Math.sin(k * Math.PI / 4))], err: Math.abs(a - k * Math.PI / 4) * 180 / Math.PI };
  }
  function lockedAdvance(g, st, cx, cy, sx, sy) {
    const L = st.lock, len = Math.hypot(L.d[0], L.d[1]), ux = L.d[0] / len, uy = L.d[1] / len;
    const rx = cx - (L.o[0] + .5), ry = cy - (L.o[1] + .5);
    const along = rx * ux + ry * uy, perp = Math.abs(rx * uy - ry * ux);
    const at = (st.last[0] - L.o[0]) * ux + (st.last[1] - L.o[1]) * uy;
    // let go when well off the line, going back, or clearly turning away (heading > 25 degrees off)
    const tr = st.trail, hx = cx - tr[0][0], hy = cy - tr[0][1], hl = Math.hypot(hx, hy);
    const turning = hl >= HEAD_LEN * 0.8 && perp > 0.3 && (hx * ux + hy * uy) / hl < Math.cos(25 * Math.PI / 180);
    if (perp > LOCK_OFF || along < at - 0.75 * len || turning) { st.lock = null; st.trail = [[cx, cy]]; return false; }
    let guard = 0;
    while (guard++ < 80 && perp <= 0.6 && along - ((st.last[0] - L.o[0]) * ux + (st.last[1] - L.o[1]) * uy) >= 0.75 * len) {
      if (!tryLink(g, st, [st.last[0] + L.d[0], st.last[1] + L.d[1]], sx, sy)) { showTip(st.failReason, sx, sy); st.lock = null; st.trail = [[cx, cy]]; return true; }
    }
    showTip(null);
    return true;
  }
  function roadAdvance(g, t, sx, sy) {
    const st = S.stroke;
    // still over the building the stroke started on: wait until the cursor
    // leaves it, so the road heads from the door to where the cursor goes next
    if (st.from && !st.did && buildingOn(g, t) === st.from) { st.trail = null; return; }
    const [wx, wy] = cam.toWorld(sx, sy);
    const cx = wx / 32, cy = wy / 32;                       // cursor in tile units
    const tr = st.trail || (st.trail = []);
    tr.push([cx, cy]);
    while (tr.length > 2 && Math.hypot(cx - tr[1][0], cy - tr[1][1]) >= HEAD_LEN) tr.shift();
    if (!st.lock && !st.final) {
      const hx = cx - tr[0][0], hy = cy - tr[0][1];
      if (Math.hypot(hx, hy) >= HEAD_LEN) {
        const n = nearestDir(hx, hy);
        // only when the cursor is also roughly along that line from the road end
        const vx = cx - (st.last[0] + .5), vy = cy - (st.last[1] + .5);
        if (n.err <= SNAP_DEG && vx * n.d[0] + vy * n.d[1] > 0) st.lock = { d: n.d, o: st.last.slice() };
      }
    }
    if (st.lock && lockedAdvance(g, st, cx, cy, sx, sy)) return;
    // The first tile waits until the mouse has moved far enough for its heading to
    // be known (and the snap above to lock on), so a stroke starts on its line.
    // Measured from where the drag began, not the tile centre: pressed near a
    // corner, the centre lies off the line and a slow diagonal drag used to take
    // a straight first step and run one tile off. On release the end is known.
    if (!st.did && !st.final && Math.hypot(cx - tr[0][0], cy - tr[0][1]) < HEAD_LEN) return;
    let guard = 0;
    while (guard++ < 80) {
      const vx = cx - (st.last[0] + .5), vy = cy - (st.last[1] + .5);
      // step once the cursor is about a tile away, toward the nearest of the
      // 8 directions (smoother curves than stepping into whichever tile the
      // cursor enters first, which made staircases)
      if (Math.hypot(vx, vy) < 0.95) break;
      // Try the step toward the cursor, then the two neighbouring directions
      // (closest to the cursor first). This steps around tight gaps and
      // blocked tiles instead of stopping the stroke.
      const [dx, dy] = nearestDir(vx, vy).d;
      const i0 = RING.findIndex(d => d[0] === dx && d[1] === dy);
      const cands = [RING[i0], RING[(i0 + 1) % 8], RING[(i0 + 7) % 8]]
        .map(d => ({ d, score: (d[0] * vx + d[1] * vy) / Math.hypot(d[0], d[1]) }))
        .sort((a, b) => b.score - a.score);
      cands.unshift(cands.splice(cands.findIndex(c => c.d === RING[i0]), 1)[0]);
      let moved = false;
      for (const { d, score } of cands) {
        if (score <= 0) continue;
        if (tryLink(g, st, [st.last[0] + d[0], st.last[1] + d[1]], sx, sy)) { moved = true; break; }
      }
      if (moved) { showTip(null); continue; }
      showTip(st.failReason, sx, sy);
      break;
    }
  }
  function eraseAlong(g, t) {
    const st = S.stroke; let [x, y] = st.last; const tx = t[0], ty = t[1];
    const n = Math.max(Math.abs(tx - x), Math.abs(ty - y)), x0 = x, y0 = y;
    for (let i = (st.first ? 0 : 1); i <= n; i++) {
      const p = n ? [Math.round(x0 + (tx - x0) * i / n), Math.round(y0 + (ty - y0) * i / n)] : [x0, y0];
      const tgt = eraseTarget(g, p);
      if (tgt) { const res = sim.act(g, { type: 'erase', tile: tgt }); if (res.ok) { st.did = true; hooks.build('untick'); hooks.changed(); } }
    }
    st.first = false; st.last = t;
  }

  // ----- paint tools (one-way, fast lane): drag along roads -----
  // The first road dragged over decides: a plain road gets painted (a one-way
  // the way the drag goes), a painted one gets cleared; the rest of the drag
  // does the same. Dragging a one-way the other way round turns it.
  const PAINT = { oneway: true, fast: true };
  function linkOf(g, p, q) {
    for (const l of g.links) {
      if (l.a[0] === p[0] && l.a[1] === p[1] && l.b[0] === q[0] && l.b[1] === q[1]) return l;
      if (l.b[0] === p[0] && l.b[1] === p[1] && l.a[0] === q[0] && l.a[1] === q[1]) return l;
    }
    return null;
  }
  // state of a link as the paint action that would bring it back
  function stateOf(l, p, q, what) {
    if (what === 'fast') return { from: p, to: q, value: l.fast ? 1 : 0 };
    if (!l.ow) return { from: p, to: q, value: 0 };
    const fwd = (l.ow === 1) === (l.a[0] === p[0] && l.a[1] === p[1]);
    return fwd ? { from: p, to: q, value: 1 } : { from: q, to: p, value: 1 };
  }
  function paintLink(g, st, p, q, sx, sy) {
    const l = linkOf(g, p, q);
    if (!l) return false;
    const what = S.tool;
    if (!st.mode) {
      const on = what === 'fast' ? !!l.fast : !!l.ow && stateOf(l, p, q, what).from === p;
      st.mode = on ? 'clear' : 'set';
    }
    const before = stateOf(l, p, q, what);
    const res = sim.act(g, { type: 'paint', what, from: p, to: q, value: st.mode === 'set' ? 1 : 0 });
    if (res.ok) { st.done.push({ what, ...before }); hooks.build(st.mode === 'set' ? 'tick' : 'untick'); hooks.changed(); showTip(null); }
    else if (!/^(Already|Not) /.test(res.reason)) showTip(res.reason, sx, sy);
    return true;
  }
  function paintStep(g, st, p, q, sx, sy) {
    if (paintLink(g, st, p, q, sx, sy)) return;
    // a diagonal hop of the cursor round a corner: go via the corner tile
    if (p[0] !== q[0] && p[1] !== q[1]) {
      for (const m of [[q[0], p[1]], [p[0], q[1]]]) {
        if (linkOf(g, p, m) && linkOf(g, m, q)) { paintLink(g, st, p, m, sx, sy); paintLink(g, st, m, q, sx, sy); return; }
      }
    }
  }
  function paintAlong(g, t, sx, sy) {
    const st = S.stroke, [x0, y0] = st.last;
    const n = Math.max(Math.abs(t[0] - x0), Math.abs(t[1] - y0));
    if (!n) return;
    let prev = st.last;
    for (let i = 1; i <= n; i++) {
      const p = [Math.round(x0 + (t[0] - x0) * i / n), Math.round(y0 + (t[1] - y0) * i / n)];
      paintStep(g, st, prev, p, sx, sy);
      prev = p;
    }
    st.last = t;
  }

  // ----- box clear (erase tool, left drag): everything inside the box goes, all refunded -----
  function boxOf(st) {
    return [Math.min(st.a[0], st.b[0]), Math.min(st.a[1], st.b[1]), Math.max(st.a[0], st.b[0]), Math.max(st.a[1], st.b[1])];
  }
  function setBoxPreview(g, st) {
    const [x0, y0, x1, y1] = boxOf(st);
    S.preview = { tool: 'erase', cells: [], box: [x0, y0, x1, y1], ok: true }; hooks.tip(null);
  }
  function clearBox(g, st, sx, sy) {
    const [x0, y0, x1, y1] = boxOf(st);
    let n = 0; const r0 = g.inventory.road;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!inMap(g, [x, y])) continue;
      let tgt = eraseTarget(g, [x, y]), guard = 0;
      while (tgt && guard++ < 4) {
        if (!sim.act(g, { type: 'erase', tile: tgt }).ok) break;
        n++; tgt = eraseTarget(g, [x, y]);
      }
    }
    const back = g.inventory.road - r0;
    if (n) { hooks.build('untick'); hooks.changed(); showTip(back > 0 ? 'Cleared, +' + back + ' road back' : 'Cleared', sx, sy); }
  }

  // ----- pointer events -----
  function onDown(e) {
    hooks.gesture();
    const [sx, sy] = localPos(e); S.mouse = [sx, sy]; S.hasMouse = true;
    if (e.pointerType === 'touch') {
      S.ptrs.set(e.pointerId, [sx, sy]);
      if (S.ptrs.size >= 2) { S.stroke = null; beginGesture(); canvas.setPointerCapture(e.pointerId); return; }
    }
    if (!hooks.active()) return;
    canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || (e.button === 0 && S.space)) { S.pan = { x: sx, y: sy }; if (S.space) S.spaceUsed = true; e.preventDefault(); return; }
    const g = getGame(); if (!g) return;
    const t = cam.tileAt(sx, sy);
    // highway: the start was clicked earlier; this click places the end (right click cancels)
    if (S.stroke && S.stroke.pending) {
      const st = S.stroke;
      if (e.button === 2) { S.stroke = null; setPreview(g, t, sx, sy); return; }
      if (e.button !== 0 && e.pointerType !== 'touch') return;
      st.pending = false; st.id = e.pointerId;
      return;
    }
    if (e.button === 2) { S.stroke = { kind: 'erase', last: t, first: true, did: false, id: e.pointerId }; eraseAlong(g, t); return; }
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    const tool = S.tool;
    if (tool === 'road') { const [wx, wy] = cam.toWorld(sx, sy); S.stroke = { kind: 'road', last: roadStart(g, t), from: buildingOn(g, t), tiles: [], did: false, id: e.pointerId, trail: [[wx / 32, wy / 32]] }; }
    else if (tool === 'erase') { S.stroke = { kind: 'box', a: t, b: t, id: e.pointerId }; setBoxPreview(g, S.stroke); return; }
    else if (tool === 'light' || tool === 'roundabout' || tool === 'sign') S.stroke = { kind: 'click', t, id: e.pointerId };
    else if (PAINT[tool]) S.stroke = { kind: 'paint', last: t, mode: null, done: [], id: e.pointerId };
    else S.stroke = { kind: 'line', a: t, b: t, id: e.pointerId };
    setPreview(g, t, sx, sy);
  }

  function onMove(e) {
    const [sx, sy] = localPos(e); S.mouse = [sx, sy]; S.hasMouse = true;
    if (e.pointerType === 'touch' && S.ptrs.has(e.pointerId)) S.ptrs.set(e.pointerId, [sx, sy]);
    if (S.gesture && S.ptrs.size >= 2) { updateGesture(); return; }
    if (S.pan) { cam.pan(sx - S.pan.x, sy - S.pan.y); S.pan.x = sx; S.pan.y = sy; return; }
    const g = getGame(); if (!g || !hooks.active()) return;
    const t = cam.tileAt(sx, sy), st = S.stroke;
    if (st && (st.id === e.pointerId || st.pending)) {
      if (st.kind === 'road') roadAdvance(g, t, sx, sy);
      else if (st.kind === 'erase') eraseAlong(g, t);
      else if (st.kind === 'paint') paintAlong(g, t, sx, sy);
      else if (st.kind === 'box') { st.b = t; setBoxPreview(g, st); return; }
      else if (st.kind === 'click' && (t[0] !== st.t[0] || t[1] !== st.t[1])) { st.t = t; }
      setPreview(g, t, sx, sy);
    } else if (e.pointerType !== 'touch') setPreview(g, t, sx, sy);
  }

  function onUp(e) {
    S.ptrs.delete(e.pointerId);
    if (S.gesture && S.ptrs.size < 2) { S.gesture = null; }
    if (S.pan && (e.button === 1 || e.button === 0)) { S.pan = null; }
    const st = S.stroke; if (!st || st.id !== e.pointerId) return;
    S.stroke = null;
    const g = getGame(); if (!g) return;
    const [sx, sy] = localPos(e), t = cam.tileAt(sx, sy);
    if (st.kind === 'box') { clearBox(g, st, sx, sy); setPreview(g, t, sx, sy); return; }
    // Letting go finishes the road to the tile under the cursor. A drag into the
    // next tile ends before the stroke has a heading, and a stroke only steps
    // once the cursor is nearly a tile past its end (see roadAdvance), so
    // without this the road often stopped one tile short of where you let go.
    // A stroke locked onto a line stalls when the cursor drifts a little off it,
    // so first drop the lock and walk the road on toward where you let go.
    if (st.kind === 'road') { st.lock = null; st.final = true; S.stroke = st; roadAdvance(g, t, sx, sy); S.stroke = null; }
    if (st.kind === 'road' && Math.max(Math.abs(t[0] - st.last[0]), Math.abs(t[1] - st.last[1])) === 1 && !buildingAt(g, t)) {
      if (!tryLink(g, st, t, sx, sy)) showTip(st.failReason, sx, sy);
    }
    if (st.kind === 'road' && st.tiles.length) pushHistory({ type: 'road', tiles: st.tiles });
    else if (st.kind === 'paint') { if (st.done.length) pushHistory({ type: 'paint', undo: st.done }); }
    else if (st.kind === 'click') {
      // a sign clicked again turns; undo turns it back
      const had = S.tool === 'sign' ? (g.signs || []).find(s => s.x === t[0] && s.y === t[1]) : null;
      const prev = had ? had.line : null;
      const act = { type: S.tool, tile: t }, res = sim.act(g, act);
      if (res.ok) { pushHistory({ type: S.tool, tile: t, prev }); hooks.changed(); } else showTip(res.reason, sx, sy);
    } else if (st.kind === 'line') {
      const b = snapEnd(g, st.a, t);
      if (b[0] === st.a[0] && b[1] === st.a[1] && S.tool === 'highway' && !st.clicked) {
        // a click without a drag: keep the start and wait for a click on the end
        st.pending = true; st.clicked = true; st.id = null; S.stroke = st; setPreview(g, t, sx, sy); return;
      }
      if (b[0] === st.a[0] && b[1] === st.a[1]) { showTip(null); }
      else {
        const act = lineAction(S.tool, st.a, b), res = sim.act(g, act);
        if (res.ok) { pushHistory({ type: S.tool, act, id: S.tool === 'highway' ? g.highways[g.highways.length - 1].id : null }); hooks.changed(); } else showTip(res.reason, sx, sy);
      }
    }
    if (e.pointerType === 'touch') S.preview = null; else setPreview(g, t, sx, sy);
  }

  function beginGesture() {
    const p = [...S.ptrs.values()];
    S.gesture = { d: Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) || 1, mx: (p[0][0] + p[1][0]) / 2, my: (p[0][1] + p[1][1]) / 2 };
    S.preview = null; hooks.tip(null);
  }
  function updateGesture() {
    const p = [...S.ptrs.values()], d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) || 1, mx = (p[0][0] + p[1][0]) / 2, my = (p[0][1] + p[1][1]) / 2, gs = S.gesture;
    cam.pan(mx - gs.mx, my - gs.my); cam.zoomAt(mx, my, d / gs.d); gs.d = d; gs.mx = mx; gs.my = my;
  }
  function onWheel(e) {
    e.preventDefault(); const [sx, sy] = localPos(e);
    cam.zoomAt(sx, sy, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
    const g = getGame(); if (g && hooks.active() && !S.stroke) setPreview(g, cam.tileAt(sx, sy), sx, sy);
  }
  function onLeave(e) { if (!S.stroke && e.pointerType !== 'touch') { S.preview = null; hooks.tip(null); } }

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', e => { S.ptrs.delete(e.pointerId); S.stroke = null; S.pan = null; S.gesture = null; });
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.style.touchAction = 'none';

  // ----- history and undo -----
  function pushHistory(item) { S.history.push(item); if (S.history.length > 12) S.history.shift(); }
  function undo() {
    const g = getGame(); if (!g || !S.history.length) return false;
    const h = S.history.pop();
    const erase = t => sim.act(g, { type: 'erase', tile: t });
    let res = { ok: true };
    // erasing a stroke's last tile also clears its first when that was the only link
    if (h.type === 'road') { for (const t of [...h.tiles].reverse()) { const r = erase(t); if (!r.ok && r.reason !== 'Nothing to erase') res = r; } }
    else if (h.type === 'bridge') res = h.act.path.length > 2 ? erase(h.act.path[1]) : { ok: false, reason: "Can't undo that, erase it" };
    else if (h.type === 'tunnel') {
      const a = h.act.a, b = h.act.b, dx = sign(b[0] - a[0]), dy = sign(b[1] - a[1]);
      res = erase([a[0] + dx, a[1] + dy]);
    } else if (h.type === 'light' || h.type === 'roundabout') res = sim.act(g, { type: 'unplace', what: h.type, tile: h.tile });
    else if (h.type === 'sign') res = h.prev === null || h.prev === undefined ? sim.act(g, { type: 'unplace', what: 'sign', tile: h.tile }) : sim.act(g, { type: 'sign', tile: h.tile, line: h.prev });
    else if (h.type === 'paint') { for (const u of [...h.undo].reverse()) { const r = sim.act(g, { type: 'paint', ...u }); if (!r.ok) res = r; } }
    else if (h.type === 'highway') res = sim.act(g, { type: 'unplace', what: 'highway', id: h.id });
    else res = { ok: false, reason: "Can't undo that, erase it" };
    if (res.ok) { hooks.build('untick'); hooks.changed(); }
    else showTip(res.reason, S.mouse[0], S.mouse[1]);
    return res.ok;
  }

  return {
    state: S,
    get tool() { return S.tool; },
    setTool(t) { S.tool = t; S.stroke = null; S.preview = null; hooks.tip(null); },
    get preview() { return S.preview; },
    // true while a build stroke (road, bridge, tunnel, highway) is held down
    get drawing() { return !!S.stroke && (S.stroke.kind === 'road' || S.stroke.kind === 'line' || S.stroke.kind === 'box' || S.stroke.kind === 'paint'); },
    // a button is held on the map (any tool, erase drags too; not a highway waiting for its end click)
    get stroking() { return !!S.stroke && !S.stroke.pending; },
    // a highway start is placed and waits for a click on its end
    get pendingLine() { return !!S.stroke && !!S.stroke.pending; },
    get mouse() { return S.mouse; },
    get hasMouse() { return S.hasMouse; },
    clearHistory() { S.history.length = 0; S.stroke = null; S.preview = null; },
    undo,
    refreshPreview() { const g = getGame(); if (g && S.hasMouse && hooks.active() && !S.stroke) setPreview(g, cam.tileAt(S.mouse[0], S.mouse[1]), S.mouse[0], S.mouse[1]); },
    cancel() { S.stroke = null; S.preview = null; S.pan = null; hooks.tip(null); },
  };
}
