import { T, RW, LANE, HLANE, HLANE2, C, COL, MARK, glyph, doorTile } from './palette.js';
import { GRACE, STORE_MAX } from '../tuning.js';
import { drawPose } from '../sim/traffic.js';

const TAU = Math.PI * 2;
const DOTS = GRACE;           // waiting-trip dots before the ring starts
const P = (x, y) => [(x + .5) * T, (y + .5) * T];

function glowSprite(color, r) {
  const s = Math.ceil(r * 2 * 3), c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d'), gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, color); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  return c;
}
function hash(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
const tcell = (m, x, y) => (x < 0 || y < 0 || x >= m.w || y >= m.h) ? '#' : (m.terrain[y][x] || '#');

export function createRenderer(canvas) {
  // desynchronized: low-latency canvas, so the hover box keeps up with the real mouse
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let dpr = 1, vw = 800, vh = 600;
  const sprites = {
    head: glowSprite('rgba(255,241,193,.75)', 5), tail: glowSprite('rgba(255,75,58,.8)', 5),
    ghost: glowSprite('rgba(255,255,255,.5)', 6),
  };
  const st = {
    prev: new Map(), last: new Map(), ghosts: [], seen: new Map(), pulses: new Map(),
    newWorks: new Set(), roadSig: '', road: null, mapKey: null, dots: new Map(),
  };
  const beam = (() => { const g = ctx.createLinearGradient(4, 0, 24, 0); g.addColorStop(0, 'rgba(255,241,193,.20)'); g.addColorStop(1, 'rgba(255,241,193,0)'); return g; })();

  function resize() {
    // capped at 2: 2.5 drew 56% more pixels for little gain (P-12)
    dpr = Math.min(window.devicePixelRatio || 1, 2); vw = window.innerWidth; vh = window.innerHeight;
    canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + 'px'; canvas.style.height = vh + 'px';
    return [vw, vh];
  }
  function reset(game) {
    st.prev.clear(); st.last.clear(); st.ghosts.length = 0; st.seen.clear(); st.pulses.clear(); st.newWorks.clear(); st.dots.clear(); st.roadSig = ''; st.ghostInit = false;
    if (game) { for (const h of game.houses) st.seen.set('h' + h.id, -1e9); for (const w of game.works) st.seen.set('w' + w.id, -1e9); }
  }
  // a car's drawn pose: rounded through turns (drawPose), else the sim's own
  const poseOf = (game, c) => drawPose(game, c) || c;
  function snapshot(game) { st.prev.clear(); for (const c of game.cars) { const p = poseOf(game, c); st.prev.set(c.id, { x: p.x, y: p.y, dx: p.dx, dy: p.dy }); } }
  const pulse = (workId, now) => st.pulses.set(workId, now);
  const markNew = (workId) => st.newWorks.add(workId);

  // ---------- terrain ----------
  function rr(x, y, w, h, rad) { ctx.beginPath(); if (rad.some(Boolean)) ctx.roundRect(x, y, w, h, rad); else ctx.rect(x, y, w, h); }
  function drawTerrain(game, x0, y0, x1, y1, zoom, now) {
    const m = game.map, R = 11;
    const radii = (same, x, y, e) => {
      const u = same(x, y - 1), d = same(x, y + 1), l = same(x - 1, y), r = same(x + 1, y);
      const q = (a, b, dg) => (!a && !b && !dg) ? R + e : 0;
      return [q(u, l, same(x - 1, y - 1)), q(u, r, same(x + 1, y - 1)), q(d, r, same(x + 1, y + 1)), q(d, l, same(x - 1, y + 1))];
    };
    // ground and edge tiles
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, m.w * T, m.h * T);
    ctx.fillStyle = C.edgeTile;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (tcell(m, x, y) === '#' && x >= 0 && y >= 0 && x < m.w && y < m.h) ctx.fillRect(x * T, y * T, T, T);
    // parks
    const isP = (x, y) => tcell(m, x, y) === 'p';
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!isP(x, y)) continue;
      ctx.fillStyle = C.park; rr(x * T - .5, y * T - .5, T + 1, T + 1, radii(isP, x, y, .5)); ctx.fill();
    }
    ctx.fillStyle = C.tree;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!isP(x, y)) continue;
      for (let i = 0; i < 2; i++) { const a = hash(x * 3 + i, y), b = hash(x, y * 3 + i + 7); ctx.beginPath(); ctx.arc((x + .2 + a * .6) * T, (y + .2 + b * .6) * T, 3.5 + hash(x + i, y + 5) * 2.5, 0, TAU); ctx.fill(); }
    }
    // hills
    const isH = (x, y) => tcell(m, x, y) === '^';
    ctx.fillStyle = C.hill;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!isH(x, y)) continue;
      rr(x * T - .5, y * T - .5, T + 1, T + 1, radii(isH, x, y, .5)); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 1; ctx.lineCap = 'round';
    for (const k of [7, 13]) {
      ctx.beginPath();
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (!isH(x, y)) continue;
        const px = x * T, py = y * T, u = isH(x, y - 1), d = isH(x, y + 1), l = isH(x - 1, y), r = isH(x + 1, y);
        if (!u) { const a = (l && !isH(x - 1, y - 1)) ? 0 : k, b = (r && !isH(x + 1, y - 1)) ? T : T - k; ctx.moveTo(px + a, py + k); ctx.lineTo(px + b, py + k); }
        if (!d) { const a = (l && !isH(x - 1, y + 1)) ? 0 : k, b = (r && !isH(x + 1, y + 1)) ? T : T - k; ctx.moveTo(px + a, py + T - k); ctx.lineTo(px + b, py + T - k); }
        if (!l) { const a = (u && !isH(x - 1, y - 1)) ? 0 : k, b = (d && !isH(x - 1, y + 1)) ? T : T - k; ctx.moveTo(px + k, py + a); ctx.lineTo(px + k, py + b); }
        if (!r) { const a = (u && !isH(x + 1, y - 1)) ? 0 : k, b = (d && !isH(x + 1, y + 1)) ? T : T - k; ctx.moveTo(px + T - k, py + a); ctx.lineTo(px + T - k, py + b); }
      }
      ctx.stroke();
    }
    // water: edge pass then fill pass
    const isW = (x, y) => tcell(m, x, y) === '~';
    ctx.fillStyle = C.waterEdge;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!isW(x, y)) continue; rr(x * T - 2.5, y * T - 2.5, T + 5, T + 5, radii(isW, x, y, 2.5)); ctx.fill();
    }
    ctx.fillStyle = C.water;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (!isW(x, y)) continue; rr(x * T - .5, y * T - .5, T + 1, T + 1, radii(isW, x, y, .5)); ctx.fill();
    }
    // grid dots, only up close
    if (zoom > 0.45) {
      ctx.fillStyle = 'rgba(255,255,255,.045)';
      for (let y = Math.max(0, y0); y <= Math.min(m.h, y1 + 1); y++) for (let x = Math.max(0, x0); x <= Math.min(m.w, x1 + 1); x++) ctx.fillRect(x * T - 1, y * T - 1, 2, 2);
    }
    // map bounds
    ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(-2, -2, m.w * T + 4, m.h * T + 4, 12); ctx.stroke();
  }

  // ---------- build grid: tile outlines that fade in while a road is being drawn ----------
  function drawBuildGrid(game, x0, y0, x1, y1, f, now) {
    const target = f.drawing ? 1 : 0, dt = Math.min(.1, (now - (st.gridT || now)) / 1000);
    st.gridT = now;
    st.grid = (st.grid || 0) + (target - (st.grid || 0)) * Math.min(1, dt * (target ? 14 : 8));
    if (st.grid < .01) { st.grid = 0; return; }
    const m = game.map, a = st.grid;
    const gx0 = Math.max(0, x0), gy0 = Math.max(0, y0), gx1 = Math.min(m.w, x1 + 1), gy1 = Math.min(m.h, y1 + 1);
    const lines = () => {
      ctx.beginPath();
      for (let x = gx0; x <= gx1; x++) { ctx.moveTo(x * T, gy0 * T); ctx.lineTo(x * T, gy1 * T); }
      for (let y = gy0; y <= gy1; y++) { ctx.moveTo(gx0 * T, y * T); ctx.lineTo(gx1 * T, y * T); }
    };
    ctx.lineWidth = 1; ctx.lineCap = 'butt';
    // faint grid over the whole view
    ctx.strokeStyle = `rgba(200,210,235,${.07 * a})`; lines(); ctx.stroke();
    // brighter near the cursor so the next tiles read clearly
    if (f.mouse) {
      const [mx, my] = f.cam.toWorld(f.mouse[0], f.mouse[1]), r = T * 4.5;
      const g = ctx.createRadialGradient(mx, my, 0, mx, my, r);
      g.addColorStop(0, `rgba(220,228,250,${.16 * a})`); g.addColorStop(1, 'rgba(220,228,250,0)');
      // only the lines inside the glow
      const bx0 = Math.max(gx0, Math.floor((mx - r) / T)), bx1 = Math.min(gx1, Math.ceil((mx + r) / T));
      const by0 = Math.max(gy0, Math.floor((my - r) / T)), by1 = Math.min(gy1, Math.ceil((my + r) / T));
      ctx.beginPath();
      for (let x = bx0; x <= bx1; x++) { ctx.moveTo(x * T, by0 * T); ctx.lineTo(x * T, by1 * T); }
      for (let y = by0; y <= by1; y++) { ctx.moveTo(bx0 * T, y * T); ctx.lineTo(bx1 * T, y * T); }
      ctx.strokeStyle = g; ctx.stroke();
    }
    ctx.lineCap = 'round';
  }

  // ---------- roads ----------
  function buildRoads(game) {
    let sig = game.links.length * 7 + game.map.w;
    for (const l of game.links) sig = (sig * 31 + l.a[0] * 977 + l.a[1] * 131 + l.b[0] * 17 + l.b[1] * 3 + (l.kind === 'bridge' ? 5 : 0) + (l.fast ? 7 : 0) + (l.ow || 0) * 11) | 0;
    if (sig === st.roadSig && st.road) return st.road;
    st.roadSig = sig;
    const W = game.map.w, adj = new Map();
    const add = (a, b) => { const k = a[1] * W + a[0]; if (!adj.has(k)) adj.set(k, { x: a[0], y: a[1], n: [] }); const o = adj.get(k); if (!o.n.some(n => n[0] === b[0] && n[1] === b[1])) o.n.push(b); };
    for (const l of game.links) { add(l.a, l.b); add(l.b, l.a); }
    const path = new Path2D();
    for (const t of adj.values()) {
      const c = P(t.x, t.y), mids = t.n.map(n => { const q = P(n[0], n[1]); return [(c[0] + q[0]) / 2, (c[1] + q[1]) / 2]; });
      if (t.n.length === 2) {
        const d0 = [t.n[0][0] - t.x, t.n[0][1] - t.y], d1 = [t.n[1][0] - t.x, t.n[1][1] - t.y];
        path.moveTo(mids[0][0], mids[0][1]);
        if (d0[0] + d1[0] === 0 && d0[1] + d1[1] === 0) path.lineTo(mids[1][0], mids[1][1]);
        else path.quadraticCurveTo(c[0], c[1], mids[1][0], mids[1][1]);
      } else for (const m of mids) { path.moveTo(c[0], c[1]); path.lineTo(m[0], m[1]); }
    }
    const rails = [];
    for (const l of game.links) if (l.kind === 'bridge') rails.push(l);
    // fast lanes follow the road's own shape: a curve where both roads of a
    // bend are fast, else straight out from the tile centre
    const fast = new Path2D(), arrows = [];
    const lk = new Map();
    const addL = (a, b, l) => { const k = a[1] * W + a[0]; if (!lk.has(k)) lk.set(k, { x: a[0], y: a[1], n: [] }); lk.get(k).n.push([b, l]); };
    let anyFast = false;
    for (const l of game.links) { addL(l.a, l.b, l); addL(l.b, l.a, l); if (l.fast) anyFast = true; }
    if (anyFast) for (const t of lk.values()) {
      const c = P(t.x, t.y), mid = (n) => { const q = P(n[0], n[1]); return [(c[0] + q[0]) / 2, (c[1] + q[1]) / 2]; };
      if (t.n.length === 2 && t.n[0][1].fast && t.n[1][1].fast) {
        const [m0, m1] = [mid(t.n[0][0]), mid(t.n[1][0])];
        const d0 = [t.n[0][0][0] - t.x, t.n[0][0][1] - t.y], d1 = [t.n[1][0][0] - t.x, t.n[1][0][1] - t.y];
        fast.moveTo(m0[0], m0[1]);
        if (d0[0] + d1[0] === 0 && d0[1] + d1[1] === 0) fast.lineTo(m1[0], m1[1]); else fast.quadraticCurveTo(c[0], c[1], m1[0], m1[1]);
      } else for (const [n, l] of t.n) if (l.fast) { const m = mid(n); fast.moveTo(c[0], c[1]); fast.lineTo(m[0], m[1]); }
    }
    // one-way arrows: one in the middle of each one-way link
    for (const l of game.links) {
      if (!l.ow) continue;
      const [p, q] = l.ow === 1 ? [l.a, l.b] : [l.b, l.a];
      const a = P(p[0], p[1]), b = P(q[0], q[1]), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      arrows.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (b[0] - a[0]) / len, (b[1] - a[1]) / len]);
    }
    st.road = { path, rails, fast: anyFast ? fast : null, arrows };
    return st.road;
  }

  function drawDriveways(game) {
    ctx.lineCap = 'round'; ctx.strokeStyle = C.road; ctx.lineWidth = 7;
    ctx.beginPath();
    for (const h of game.houses) { const d = doorTile(h, false), a = P(h.x, h.y), b = P(d[0], d[1]); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    for (const w of game.works) {
      const d = doorTile(w, true), b = P(d[0], d[1]), dir = w.door;
      ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] - dir[0] * T * .8, b[1] - dir[1] * T * .8);
    }
    ctx.stroke();
  }

  function drawRoadLayer(game, now) {
    const r = buildRoads(game);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    // tunnel stubs (edge pass folded in below)
    ctx.strokeStyle = C.roadEdge; ctx.lineWidth = RW + 3; ctx.stroke(r.path);
    drawDriveways(game);
    ctx.strokeStyle = C.road; ctx.lineWidth = RW; ctx.stroke(r.path);
    ctx.setLineDash([6, 8]); ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = 1; ctx.stroke(r.path); ctx.setLineDash([]);
    // fast lanes: a lighter road with a warm dashed centre line
    if (r.fast) {
      ctx.strokeStyle = C.fast; ctx.lineWidth = RW - 3; ctx.stroke(r.fast);
      ctx.setLineDash([5, 6]); ctx.strokeStyle = 'rgba(255,184,77,.38)'; ctx.lineWidth = 1.3; ctx.stroke(r.fast); ctx.setLineDash([]);
    }
    // one-way arrows
    if (r.arrows.length) {
      ctx.strokeStyle = 'rgba(232,235,247,.5)'; ctx.lineWidth = 1.8; ctx.beginPath();
      for (const [x, y, ux, uy] of r.arrows) {
        const nx = -uy, ny = ux;
        ctx.moveTo(x - ux * 2.5 + nx * 4, y - uy * 2.5 + ny * 4); ctx.lineTo(x + ux * 2.5, y + uy * 2.5); ctx.lineTo(x - ux * 2.5 - nx * 4, y - uy * 2.5 - ny * 4);
      }
      ctx.stroke();
    }
    // bridge rails (over water only)
    ctx.strokeStyle = C.rail; ctx.lineWidth = 2; ctx.lineCap = 'butt'; ctx.beginPath();
    const m = game.map;
    for (const l of r.rails) {
      let a = P(l.a[0], l.a[1]), b = P(l.b[0], l.b[1]);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (tcell(m, l.a[0], l.a[1]) !== '~') a = mid;
      if (tcell(m, l.b[0], l.b[1]) !== '~') b = mid;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 1) continue;
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len, o = RW / 2 + 3;
      for (const s of [-1, 1]) { ctx.moveTo(a[0] + nx * o * s, a[1] + ny * o * s); ctx.lineTo(b[0] + nx * o * s, b[1] + ny * o * s); }
    }
    ctx.stroke(); ctx.lineCap = 'round';
    // tunnels
    for (const t of game.tunnels) {
      const a = P(t.a[0], t.a[1]), b = P(t.b[0], t.b[1]);
      ctx.strokeStyle = 'rgba(255,255,255,.035)'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      for (const [p, q] of [[a, b], [b, a]]) {
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
        const bx = p[0] + ux * T * .55, by = p[1] + uy * T * .55;
        for (const [col, w] of [[C.roadEdge, RW + 3], [C.road, RW]]) {
          const g = ctx.createLinearGradient(p[0], p[1], bx + ux * T * .5, by + uy * T * .5);
          g.addColorStop(0, col); g.addColorStop(.52, col); g.addColorStop(1, 'rgba(35,42,62,0)');
          ctx.strokeStyle = g; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(bx + ux * T * .5, by + uy * T * .5); ctx.stroke();
        }
        ctx.fillStyle = '#05070d'; ctx.beginPath();
        ctx.arc(bx, by, RW * .85, Math.atan2(uy, ux) - Math.PI / 2, Math.atan2(uy, ux) + Math.PI / 2); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(bx, by, RW * .85, Math.atan2(uy, ux) - Math.PI / 2, Math.atan2(uy, ux) + Math.PI / 2); ctx.stroke();
      }
    }
    // roundabouts
    for (const rb of game.roundabouts) {
      const [rx, ry] = P(rb.x, rb.y);
      ctx.beginPath(); ctx.arc(rx, ry, T * 1.05, 0, TAU); ctx.strokeStyle = C.roadEdge; ctx.lineWidth = RW + 3; ctx.stroke();
      ctx.strokeStyle = C.road; ctx.lineWidth = RW; ctx.stroke();
      ctx.beginPath(); ctx.arc(rx, ry, T * .62, 0, TAU); ctx.fillStyle = C.park; ctx.fill(); ctx.strokeStyle = C.roadEdge; ctx.lineWidth = 1.5; ctx.stroke();
    }
    // smart lights: a lamp on each road arm, green for the road line that has the light (line = direction % 4)
    const LD = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    for (const l of game.lights) {
      const [lx, ly] = P(l.x, l.y), arms = new Set();
      for (const k of game.links) {
        const o = k.a[0] === l.x && k.a[1] === l.y ? k.b : k.b[0] === l.x && k.b[1] === l.y ? k.a : null;
        if (o) arms.add(LD.findIndex(d => d[0] === Math.sign(o[0] - l.x) && d[1] === Math.sign(o[1] - l.y)));
      }
      for (const i of arms) {
        if (i < 0) continue;
        const ux = LD[i][0] / Math.hypot(...LD[i]), uy = LD[i][1] / Math.hypot(...LD[i]);
        // on the arm, on the right-hand side of cars coming in from it
        const ox = lx + ux * T * .5 + uy * (RW / 2 + 2), oy = ly + uy * T * .5 - ux * (RW / 2 + 2);
        const go = l.phase === i % 4, c = go ? C.go : C.tail;
        ctx.globalAlpha = .55; ctx.drawImage(go ? sprites.head : sprites.tail, ox - 5, oy - 5, 10, 10); ctx.globalAlpha = 1;
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(ox, oy, 2.1, 0, TAU); ctx.fill();
      }
    }
    // priority signs: a band along the main road, a give-way line on each side
    // road (across its lane in), and a small diamond sign in the middle
    for (const sg of game.signs || []) {
      const [sx, sy] = P(sg.x, sg.y), arms = [];
      for (const k of game.links) {
        const o = k.a[0] === sg.x && k.a[1] === sg.y ? k.b : k.b[0] === sg.x && k.b[1] === sg.y ? k.a : null;
        if (o) arms.push(LD.findIndex(d => d[0] === Math.sign(o[0] - sg.x) && d[1] === Math.sign(o[1] - sg.y)));
      }
      ctx.lineCap = 'butt';
      for (const i of arms) {
        if (i < 0) continue;
        const len = Math.hypot(...LD[i]), ux = LD[i][0] / len, uy = LD[i][1] / len;
        if (i % 4 === sg.line) {
          ctx.strokeStyle = 'rgba(255,207,90,.32)'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + ux * T * .5, sy + uy * T * .5); ctx.stroke();
        } else {
          // the lane coming in is on the right of cars heading to the centre
          const bx = sx + ux * T * .42, by = sy + uy * T * .42, nx = uy, ny = -ux;
          ctx.strokeStyle = 'rgba(232,235,247,.55)'; ctx.lineWidth = 2; ctx.setLineDash([2.5, 2]);
          ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + nx * (RW / 2 - 1), by + ny * (RW / 2 - 1)); ctx.stroke(); ctx.setLineDash([]);
        }
      }
      ctx.lineCap = 'round';
      ctx.fillStyle = C.sign; ctx.strokeStyle = C.road; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(sx, sy - 4.5); ctx.lineTo(sx + 4.5, sy); ctx.lineTo(sx, sy + 4.5); ctx.lineTo(sx - 4.5, sy); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  }

  // ---------- highways ----------
  function highwayPoly(h) {
    const a = P(h.a[0], h.a[1]), b = P(h.b[0], h.b[1]);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, nx = -uy, ny = ux;
    const taper = Math.min(T * 2, L / 2), pts = [[0, RW / 2], [taper, T / 2], [L - taper, T / 2], [L, RW / 2]];
    const left = pts.map(([s, w]) => [a[0] + ux * s + nx * w, a[1] + uy * s + ny * w]);
    const right = pts.map(([s, w]) => [a[0] + ux * s - nx * w, a[1] + uy * s - ny * w]).reverse();
    return { a, b, left, right, ux, uy, nx, ny, L, taper };
  }
  function polyPath(p, dx = 0, dy = 0) {
    ctx.beginPath(); const all = [...p.left, ...p.right];
    ctx.moveTo(all[0][0] + dx, all[0][1] + dy); for (let i = 1; i < all.length; i++) ctx.lineTo(all[i][0] + dx, all[i][1] + dy); ctx.closePath();
  }
  // See-through deck (2026-11-24): half opacity, nearly clear within a few
  // tiles of the cursor, so roads and buildings underneath stay readable.
  function drawHighways(game, mw) {
    for (const h of game.highways) {
      const p = highwayPoly(h);
      let near = 0;
      if (mw) {
        const rx = mw[0] - p.a[0], ry = mw[1] - p.a[1], s = Math.max(0, Math.min(p.L, rx * p.ux + ry * p.uy));
        const d = Math.hypot(rx - p.ux * s, ry - p.uy * s) / T;
        near = Math.max(0, Math.min(1, (3 - d) / 1.5));
      }
      const deck = .5 - .38 * near;
      // drop shadow: a soft edge from a wide faint stroke instead of a blur,
      // which over a long deck was a big blur pass every frame (P-12)
      ctx.save(); ctx.globalAlpha = deck * .8; ctx.lineJoin = 'round';
      const px = 1 / (dpr * (st.zoom || 1)); // the old shadow was in screen pixels
      ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.strokeStyle = 'rgba(0,0,0,.16)'; ctx.lineWidth = 12 * px;
      polyPath(p, 5 * px, 7 * px); ctx.fill(); ctx.stroke(); ctx.restore();
      ctx.globalAlpha = deck; ctx.fillStyle = C.hwy; polyPath(p); ctx.fill();
      ctx.globalAlpha = 1 - .45 * near;
      ctx.strokeStyle = C.rail; ctx.lineWidth = 1.6; ctx.lineJoin = 'round';
      ctx.beginPath(); for (const side of [p.left, p.right]) { ctx.moveTo(side[0][0], side[0][1]); for (const q of side) ctx.lineTo(q[0], q[1]); } ctx.stroke();
      ctx.setLineDash([7, 9]); ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 1.4; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(p.a[0] + p.ux * p.taper, p.a[1] + p.uy * p.taper); ctx.lineTo(p.b[0] - p.ux * p.taper, p.b[1] - p.uy * p.taper); ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round';
      ctx.globalAlpha = 1;
    }
  }

  // ---------- cars ----------
  function drawCar(x, y, dx, dy, brake, col, alpha) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(dy, dx)); if (alpha < 1) ctx.globalAlpha = alpha;
    if (!brake) { ctx.fillStyle = beam; ctx.beginPath(); ctx.moveTo(4, -2.4); ctx.lineTo(24, -6.5); ctx.lineTo(24, 6.5); ctx.lineTo(4, 2.4); ctx.fill(); }
    ctx.fillStyle = C.body; ctx.beginPath(); ctx.roundRect(-5, -3, 10, 6, 2); ctx.fill();
    ctx.fillStyle = col + 'b0'; ctx.fill();
    const g = ctx.globalAlpha;
    ctx.globalAlpha = g * .8; for (const s of [-1.8, 1.8]) ctx.drawImage(sprites.head, 4.4 - 5, s - 5, 10, 10);
    const tr = brake ? 15 : 9; ctx.globalAlpha = g * (brake ? 1 : .75);
    for (const s of [-1.8, 1.8]) ctx.drawImage(sprites.tail, -4.7 - tr / 2, s - tr / 2, tr, tr);
    ctx.globalAlpha = g; ctx.fillStyle = C.head;
    for (const s of [-1.8, 1.8]) { ctx.beginPath(); ctx.arc(4.4, s, 1.05, 0, TAU); ctx.fill(); }
    ctx.fillStyle = C.tail;
    for (const s of [-1.8, 1.8]) { ctx.beginPath(); ctx.arc(-4.7, s, brake ? 1.45 : .9, 0, TAU); ctx.fill(); }
    ctx.restore();
  }
  function carState(game, car, alpha) {
    const p = st.prev.get(car.id), c = poseOf(game, car);
    if (!p || alpha >= 1 || Math.abs(p.x - c.x) + Math.abs(p.y - c.y) > 2) return { x: c.x, y: c.y, dx: c.dx, dy: c.dy };
    let dx = p.dx + (c.dx - p.dx) * alpha, dy = p.dy + (c.dy - p.dy) * alpha; const l = Math.hypot(dx, dy) || 1;
    return { x: p.x + (c.x - p.x) * alpha, y: p.y + (c.y - p.y) * alpha, dx: dx / l, dy: dy / l };
  }
  function drawCars(game, layerSet, alpha, now) {
    for (const c of game.cars) {
      if (!layerSet.includes(c.layer)) continue;
      const s = carState(game, c, alpha), off = c.layer === 'highway' ? (c.ln ? HLANE2 : HLANE) : LANE;
      const px = s.x * T - s.dy * off, py = s.y * T + s.dx * off;
      if (c.layer === 'tunnel') { ctx.globalAlpha = .12; ctx.drawImage(sprites.ghost, px - 9, py - 9, 18, 18); ctx.globalAlpha = 1; continue; }
      const born = st.seen.get('c' + c.id), age = born == null ? 1e9 : now - born;
      drawCar(px, py, s.dx, s.dy, c.braking, COL[c.colour] || '#aaa', Math.min(1, age / 250));
    }
  }
  function trackCars(game, now) {
    const cur = new Map();
    for (const c of game.cars) {
      cur.set(c.id, c);
      if (!st.seen.has('c' + c.id)) st.seen.set('c' + c.id, st.ghostInit ? now : -1e9);
    }
    for (const [id, c] of st.last) if (!cur.has(id)) { st.seen.delete('c' + id); if (c.layer !== 'tunnel') st.ghosts.push({ ...c, t0: now }); }
    st.last.clear(); for (const [id, c] of cur) { const p = poseOf(game, c); st.last.set(id, { x: p.x, y: p.y, dx: p.dx, dy: p.dy, colour: c.colour, layer: c.layer, ln: c.ln, braking: false }); }
    st.ghostInit = true;
    if (st.ghosts.length > 80) st.ghosts.splice(0, st.ghosts.length - 80);
  }
  function drawGhosts(now) {
    st.ghosts = st.ghosts.filter(g => now - g.t0 < 320);
    for (const g of st.ghosts) {
      const off = g.layer === 'highway' ? (g.ln ? HLANE2 : HLANE) : LANE;
      drawCar(g.x * T - g.dy * off, g.y * T + g.dx * off, g.dx, g.dy, false, COL[g.colour] || '#aaa', 1 - (now - g.t0) / 320);
    }
  }

  // ---------- buildings ----------
  const ease = k => 1 - Math.pow(1 - Math.min(1, Math.max(0, k)), 3);
  // ---------- buildings ----------
  // A glow (shadowBlur) costs a blur pass every time it is drawn, and every
  // house and workplace has two or three. With 150 buildings that was most of
  // the frame (P-12, 2026-11-25), so a settled building is drawn once into a
  // picture at the current zoom and reused; only appearing or pulsing ones are
  // drawn live. Blur is in screen pixels, so the picture matches exactly.
  const sprites2 = new Map();
  let spriteScale = 0;
  function spriteFor(key, size, pad, paint) {
    // redrawn when the zoom changes by more than 1%; there are only a dozen
    // or so of these pictures, so even redrawing them every frame of a zoom is cheap
    const want = dpr * (st.zoom || 1);
    if (Math.abs(want / (spriteScale || 1) - 1) > 0.001) { sprites2.clear(); spriteScale = want; }
    const sc = spriteScale;
    let sp = sprites2.get(key);
    if (!sp) {
      const padW = pad / sc + 2, W = size + padW * 2, px = Math.ceil(W * sc);
      const cv = document.createElement('canvas'); cv.width = cv.height = px;
      const g = cv.getContext('2d');
      g.setTransform(px / W, 0, 0, px / W, px / 2, px / 2);
      paint(g);
      sp = { cv, W, px }; sprites2.set(key, sp);
    }
    return sp;
  }
  // Put a picture 1:1 on whole screen pixels, so its edges stay as crisp as
  // drawing it live (a half-pixel offset would soften every outline).
  function blit(sp, cx, cy) {
    const m = ctx.getTransform(), a = m.a;
    const dx = Math.round(a * cx + m.e - sp.px / 2), dy = Math.round(a * cy + m.f - sp.px / 2);
    ctx.drawImage(sp.cv, (dx - m.e) / a, (dy - m.f) / a, sp.px / a, sp.px / a);
  }
  function paintHouse(g, c, colour, e) {
    const hs = T * .72 * (.6 + .4 * e);
    g.fillStyle = C.bg; g.beginPath(); g.roundRect(-hs / 2, -hs / 2, hs, hs, 5); g.fill();
    g.fillStyle = c + '22'; g.fill();
    g.shadowColor = c; g.shadowBlur = 10; g.strokeStyle = c; g.lineWidth = 2; g.stroke();
    g.shadowBlur = 6; glyph(g, MARK[colour], 0, 0, T * .16 * e, c); g.shadowBlur = 0;
  }
  function paintWork(g, c, colour, tier, e, pk) {
    const ws = T * 1.72 * (.6 + .4 * e), gs = T * .3 * (1 + .35 * pk * pk) * e;
    g.fillStyle = C.bg; g.beginPath(); g.roundRect(-ws / 2, -ws / 2, ws, ws, 9); g.fill();
    g.fillStyle = c + '1c'; g.fill();
    g.shadowColor = c; g.shadowBlur = 16; g.strokeStyle = c; g.lineWidth = 2.5; g.stroke(); g.shadowBlur = 0;
    g.strokeStyle = c + '30'; g.lineWidth = 1; g.beginPath(); g.roundRect(-ws / 2 + 6, -ws / 2 + 6, ws - 12, ws - 12, 5); g.stroke();
    if (tier === 2) { g.strokeStyle = c + '88'; g.lineWidth = 1.5; g.beginPath(); g.roundRect(-ws / 2 - 4, -ws / 2 - 4, ws + 8, ws + 8, 12); g.stroke(); }
    g.shadowColor = c; g.shadowBlur = 8 + pk * 8; glyph(g, MARK[colour], 0, 0, gs, c); g.shadowBlur = 0;
  }
  function drawHouses(game, now) {
    for (const h of game.houses) {
      const key = 'h' + h.id; if (!st.seen.has(key)) st.seen.set(key, now);
      const e = ease((now - st.seen.get(key)) / 500), [cx, cy] = P(h.x, h.y), c = COL[h.colour] || '#ccc';
      if (e >= 1) {
        const sp = spriteFor('h' + h.colour, T * .72, 24, (g) => paintHouse(g, c, h.colour, 1));
        blit(sp, cx, cy);
        continue;
      }
      ctx.save(); ctx.globalAlpha = e; ctx.translate(cx, cy); paintHouse(ctx, c, h.colour, e); ctx.restore();
      appearRing(cx, cy, T * .72, c, e);
    }
  }
  function appearRing(cx, cy, size, c, e) {
    ctx.save(); ctx.globalAlpha = (1 - e) * .8; ctx.strokeStyle = c; ctx.lineWidth = 1.6;
    const s = size * (.8 + e * .9); ctx.beginPath(); ctx.roundRect(cx - s / 2, cy - s / 2, s, s, s * .25); ctx.stroke(); ctx.restore();
  }
  function drawWorks(game, now) {
    for (const w of game.works) {
      const key = 'w' + w.id; if (!st.seen.has(key)) st.seen.set(key, now);
      const e = ease((now - st.seen.get(key)) / 500), cx = (w.x + 1) * T, cy = (w.y + 1) * T, c = COL[w.colour] || '#ccc';
      const pl = st.pulses.get(w.id), pk = pl == null ? 0 : Math.max(0, 1 - (now - pl) / 350);
      if (e >= 1 && pk === 0) {
        const sp = spriteFor('w' + w.colour + (w.tier || 1), T * 1.72 + 8, 36, (g) => paintWork(g, c, w.colour, w.tier, 1, 0));
        blit(sp, cx, cy);
        continue;
      }
      ctx.save(); ctx.globalAlpha = e; ctx.translate(cx, cy); paintWork(ctx, c, w.colour, w.tier, e, pk); ctx.restore();
      if (e < 1) appearRing(cx, cy, T * 1.72, c, e);
    }
  }
  function drawRingsAndLabels(game, now, zoom) {
    const pulse = .7 + .3 * Math.sin(now / 1000 * TAU);
    ctx.font = '600 12px Outfit, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const k = Math.max(1, .8 / zoom);
    for (const w of game.works) {
      const e = ease((now - (st.seen.get('w' + w.id) ?? now)) / 500); if (e <= 0) continue;
      const cx = (w.x + 1) * T, cy = (w.y + 1) * T, c = COL[w.colour] || '#ccc', R = T * 1.45;
      // Dots and ring keep a size on screen however far out the camera is, so
      // a workplace in trouble can be found from across the map (art.md rule 4).
      // One dot per car the workplace has asked for and not yet had (Ethan 2026-12-15):
      // a dot grows in at each ask and pops when a car arrives. More than 9 fills the ring.
      const dots = Math.min(DOTS, Math.max(0, w.demand | 0)), dr = Math.max(3.5, 4.5 / zoom), rw = Math.max(3.5, 4 / zoom);
      let ds = st.dots.get(w.id);
      if (!ds) { ds = { n: 0, born: [], pops: [] }; st.dots.set(w.id, ds); }
      if (dots > ds.n) for (let i = ds.n; i < dots; i++) ds.born[i] = now;
      else if (dots < ds.n) for (let i = dots; i < ds.n; i++) ds.pops.push({ i, t: now });
      ds.n = dots; if (ds.pops.length) ds.pops = ds.pops.filter((p) => now - p.t < 400);
      drawStore(w, ds, cx, cy, c, e, now, Math.min(1.4, k));
      const slot = (i) => { const a = -Math.PI / 2 + (i + .5) * TAU / DOTS; return [cx + Math.cos(a) * R, cy + Math.sin(a) * R]; };
      ctx.save(); ctx.globalAlpha = e;
      // the track: faint white when nothing waits, the workplace's colour once trips do
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.strokeStyle = dots ? c + '44' : 'rgba(255,255,255,.08)'; ctx.lineWidth = Math.max(3, 3 / zoom);
      const isNew = st.newWorks.has(w.id) && !(w.trips > 0);
      if (isNew) ctx.setLineDash([4, 6]); ctx.stroke(); ctx.setLineDash([]);
      // Waiting trips: one dot per trip on the ring track, clockwise from the
      // top, up to 9 (the grace). Only when all 9 are lit does the ring fill.
      if (dots) {
        // close to failing (ring over 75%): the dots turn red with the ring, so the whole workplace reads red
        const dc = w.ring > .75 ? C.danger : c;
        ctx.save(); ctx.fillStyle = dc; ctx.shadowColor = dc; ctx.shadowBlur = 8;
        ctx.beginPath(); // one path, so one glow pass for all the dots
        for (let i = 0; i < dots; i++) {
          const [x, y] = slot(i), r = dr * (.4 + .6 * ease((now - (ds.born[i] ?? 0)) / 220));
          ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
        ctx.restore();
      }
      // a car arrived: its dot opens into a fading ring
      for (const pp of ds.pops) {
        const q = (now - pp.t) / 400, [x, y] = slot(pp.i);
        ctx.save(); ctx.globalAlpha = e * (1 - q) * .9; ctx.strokeStyle = c; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(x, y, dr * (1 + 1.6 * ease(q)), 0, TAU); ctx.stroke(); ctx.restore();
      }
      if (w.ring > 0) {
        const bad = w.ring > .75; ctx.save(); if (bad) ctx.globalAlpha = e * pulse;
        ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.min(1, w.ring) * TAU); ctx.strokeStyle = bad ? C.danger : c; ctx.lineWidth = rw; ctx.lineCap = 'round';
        ctx.shadowColor = bad ? C.danger : c; ctx.shadowBlur = bad ? 14 : 6; ctx.stroke(); ctx.restore();
      }
      const label = isNew ? 'new' : String(w.trips), ly = cy - R - 11 * k;
      ctx.save(); ctx.translate(cx, ly); ctx.scale(k, k);
      const lw = ctx.measureText(label).width + 14;
      ctx.fillStyle = 'rgba(12,16,32,.85)'; ctx.beginPath(); ctx.roundRect(-lw / 2, -9, lw, 18, 9); ctx.fill();
      ctx.strokeStyle = c + '66'; ctx.lineWidth = 1; if (isNew) ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = isNew ? c : C.text; ctx.fillText(label, 0, .5);
      ctx.restore(); ctx.restore();
    }
  }

  // Stored cars (arrived with no dot to clear; the next ask uses one): small parked
  // cars along the bottom of the workplace, with faint empty spaces up to the limit.
  function drawStore(w, ds, cx, cy, c, e, now, kk) {
    const n = Math.min(STORE_MAX, w.store || 0);
    if (ds.sn == null) { ds.sn = n; ds.sborn = []; ds.sgone = []; }
    if (n > ds.sn) for (let i = ds.sn; i < n; i++) ds.sborn[i] = now;
    else if (n < ds.sn) for (let i = n; i < ds.sn; i++) ds.sgone.push({ i, t: now });
    ds.sn = n; if (ds.sgone.length) ds.sgone = ds.sgone.filter((p) => now - p.t < 450);
    // a little bigger when zoomed out, like the dots, but kept inside the building
    const pw = T * .26 * kk, ph = T * .15 * kk, y = cy + T * .56, at = (i) => cx + (i - (STORE_MAX - 1) / 2) * T * .34 * kk;
    ctx.save(); ctx.globalAlpha = e;
    ctx.strokeStyle = c + '55'; ctx.lineWidth = 1.2;
    for (let i = n; i < STORE_MAX; i++) { ctx.beginPath(); ctx.roundRect(at(i) - pw / 2, y - ph / 2, pw, ph, 2); ctx.stroke(); }
    ctx.fillStyle = c; ctx.shadowColor = c; ctx.shadowBlur = 6;
    for (let i = 0; i < n; i++) {
      const s = .5 + .5 * ease((now - (ds.sborn[i] ?? 0)) / 250);
      ctx.beginPath(); ctx.roundRect(at(i) - pw * s / 2, y - ph * s / 2, pw * s, ph * s, 2); ctx.fill();
    }
    // one used up by an ask: it lifts and fades
    for (const g of ds.sgone) {
      const q = (now - g.t) / 450; ctx.globalAlpha = e * (1 - q);
      ctx.beginPath(); ctx.roundRect(at(g.i) - pw / 2, y - ph / 2 - q * T * .25, pw, ph, 2); ctx.fill();
    }
    ctx.restore();
  }

  // ---------- preview and tutorial ----------
  function drawPreview(pv) {
    if (!pv) return;
    if (pv.box) {
      const [x0, y0, x1, y1] = pv.box, x = x0 * T + 2, y = y0 * T + 2, w = (x1 - x0 + 1) * T - 4, h = (y1 - y0 + 1) * T - 4;
      ctx.save(); ctx.fillStyle = 'rgba(255,90,78,.10)'; ctx.strokeStyle = 'rgba(255,90,78,.85)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.roundRect(x, y, w, h, 8); ctx.fill(); ctx.stroke(); ctx.restore();
      return;
    }
    const col = pv.ok ? '255,241,193' : '138,146,178';
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (pv.line) {
      const a = P(pv.line[0][0], pv.line[0][1]), b = P(pv.line[1][0], pv.line[1][1]);
      ctx.strokeStyle = `rgba(${col},.22)`; ctx.lineWidth = pv.tool === 'highway' ? T : RW;
      if (pv.tool === 'tunnel') ctx.setLineDash([4, 6]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
    }
    for (const [x, y] of pv.cells) {
      ctx.fillStyle = `rgba(${col},${pv.ok ? .24 : .12})`; ctx.strokeStyle = `rgba(${col},${pv.ok ? .85 : .5})`; ctx.lineWidth = 1.5; ctx.setLineDash(pv.ok ? [] : [3, 3]);
      ctx.beginPath(); ctx.roundRect(x * T + 3, y * T + 3, T - 6, T - 6, 8); ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      if (pv.tool === 'erase') { ctx.beginPath(); const [cx, cy] = P(x, y); ctx.moveTo(cx - 5, cy - 5); ctx.lineTo(cx + 5, cy + 5); ctx.moveTo(cx + 5, cy - 5); ctx.lineTo(cx - 5, cy + 5); ctx.stroke(); }
      if (pv.tool === 'roundabout') { const [cx, cy] = P(x, y); ctx.beginPath(); ctx.arc(cx, cy, T * 1.05, 0, TAU); ctx.stroke(); }
    }
    ctx.restore();
  }
  function drawTutorial(tu, now) {
    if (!tu) return;
    const a = P(tu.from[0], tu.from[1]), b = P(tu.to[0], tu.to[1]);
    // route made of straight and 45-degree steps
    const pts = [a]; let x = tu.from[0], y = tu.from[1], guard = 0;
    while ((x !== tu.to[0] || y !== tu.to[1]) && guard++ < 100) {
      const dx = tu.to[0] - x, dy = tu.to[1] - y, ax = Math.abs(dx), ay = Math.abs(dy);
      let sx = Math.sign(dx), sy = Math.sign(dy);
      if (ax >= 2 * ay) sy = 0; else if (ay >= 2 * ax) sx = 0;
      x += sx; y += sy; pts.push(P(x, y));
    }
    let len = 0; const seg = []; for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(l); len += l; }
    const period = 3200, ph = (now % period) / period, move = Math.min(1, Math.max(0, (ph - .15) / .6)), press = ph < .15 ? ph / .15 : ph < .75 ? 1 : 1 - (ph - .75) / .25;
    let d = move * len, hx = pts[0][0], hy = pts[0][1];
    for (let i = 0; i < seg.length; i++) { if (d <= seg[i] || i === seg.length - 1) { const t = seg[i] ? Math.min(1, d / seg[i]) : 0; hx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t; hy = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t; break; } d -= seg[i]; }
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,241,193,.28)'; ctx.lineWidth = RW; ctx.beginPath();
    let dd = move * len; ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 0; i < seg.length && dd > 0; i++) { const t = Math.min(1, dd / seg[i]); ctx.lineTo(pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t); dd -= seg[i]; }
    ctx.stroke();
    ctx.globalAlpha = Math.min(1, press * 1.4) * .95;
    ctx.translate(hx, hy);
    ctx.fillStyle = 'rgba(255,241,193,.22)'; ctx.strokeStyle = '#fff1c1'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 11 - press * 2, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,241,193,.9)'; ctx.beginPath(); ctx.roundRect(-3.5, 2, 7, 22, 3.5); ctx.fill();
    ctx.beginPath(); ctx.roundRect(-8, 15, 17, 14, 6); ctx.fill();
    ctx.restore();
  }

  // ---------- insight: jams, workplace focus, loss spot ----------
  // Lanes where cars lose time glow amber, then red (notes/art.md, Insight).
  function drawJams(jams, layer) {
    if (!jams || !jams.length) return;
    ctx.save(); ctx.lineCap = 'round';
    for (const { e, level } of jams) {
      if ((e.layer === 'highway') !== (layer === 'highway')) continue;
      const off = e.layer === 'highway' ? HLANE : RW * .24, trim = Math.min(.25, e.len * .2);
      const ax = (e.fx + .5 + e.dx * trim) * T - e.dy * off, ay = (e.fy + .5 + e.dy * trim) * T + e.dx * off;
      const bx = (e.fx + .5 + e.dx * (e.len - trim)) * T - e.dy * off, by = (e.fy + .5 + e.dy * (e.len - trim)) * T + e.dx * off;
      const g = Math.round(184 - 94 * level), b = Math.round(77 + level);
      ctx.strokeStyle = `rgba(255,${g},${b},${(.28 + .42 * level).toFixed(2)})`;
      ctx.lineWidth = RW * (.42 + .12 * level);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
    ctx.restore();
  }
  // Pointing at a workplace: a line to each of its houses, coloured by how its last trip went.
  // A pointed-at house: a line to the workplace it goes to, coloured by its last
  // trip like the workplace view (grey dashed: its roads don't reach it).
  function drawHouseFocus(fo, now) {
    const hx = (fo.x + .5) * T, hy = (fo.y + .5) * T, c = COL[fo.colour] || '#ccc';
    ctx.save(); ctx.lineCap = 'round';
    if (fo.work) {
      const wx = (fo.work.x + 1) * T, wy = (fo.work.y + 1) * T, r = fo.dur == null ? null : fo.dur / Math.max(0.5, fo.ideal);
      const col = !fo.work.ok ? C.muted : r == null ? C.text : r < 1.6 ? C.go : r < 2.6 ? C.warm : C.danger;
      ctx.strokeStyle = col; ctx.globalAlpha = fo.work.ok ? .8 : .4; ctx.lineWidth = 2;
      ctx.setLineDash(fo.work.ok ? [] : [4, 6]);
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(wx, wy); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = .8; ctx.strokeStyle = c; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(wx - T * 1.1, wy - T * 1.1, T * 2.2, T * 2.2, 12); ctx.stroke();
    }
    ctx.globalAlpha = .9; ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.setLineDash([5, 5]); ctx.lineDashOffset = -now / 60;
    ctx.beginPath(); ctx.arc(hx, hy, T * .62, 0, TAU); ctx.stroke();
    ctx.restore();
  }
  function drawFocus(fo, now) {
    if (!fo) return;
    if (fo.kind === 'house') { drawHouseFocus(fo, now); return; }
    const wx = (fo.x + 1) * T, wy = (fo.y + 1) * T, c = COL[fo.colour] || '#ccc';
    ctx.save(); ctx.lineCap = 'round';
    for (const h of fo.houses) {
      const hx = (h.x + .5) * T, hy = (h.y + .5) * T;
      const col = !h.ok ? C.muted : h.ratio == null ? C.text : h.ratio < 1.6 ? C.go : h.ratio < 2.6 ? C.warm : C.danger;
      if (h.other) continue; // served by another workplace of this colour: no line
      ctx.strokeStyle = col; ctx.globalAlpha = h.ok ? .55 : .35; ctx.lineWidth = 1.5;
      ctx.setLineDash(h.ok ? [] : h.road ? [10, 5, 2, 5] : [4, 6]); // dash-dot: on roads that don't join; dashed: no road
      ctx.beginPath(); ctx.moveTo(wx, wy); ctx.lineTo(hx, hy); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = .9; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(hx, hy, T * .55, 0, TAU); ctx.stroke();
      if (!h.road) { ctx.beginPath(); ctx.moveTo(hx - 4, hy - 4); ctx.lineTo(hx + 4, hy + 4); ctx.moveTo(hx + 4, hy - 4); ctx.lineTo(hx - 4, hy + 4); ctx.stroke(); }
    }
    ctx.globalAlpha = .8; ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.setLineDash([5, 5]); ctx.lineDashOffset = -now / 60;
    ctx.beginPath(); ctx.roundRect(wx - T * 1.1, wy - T * 1.1, T * 2.2, T * 2.2, 12); ctx.stroke();
    ctx.restore();
  }
  // Other players' cursors in co-op: a small ring and dot, same size at any zoom.
  function drawPeers(list) {
    if (!list || !list.length) return;
    const k = 1 / (st.zoom || 1);
    ctx.save(); ctx.strokeStyle = '#9fd8ff'; ctx.fillStyle = '#9fd8ff'; ctx.lineWidth = 2 * k; ctx.shadowColor = '#9fd8ff'; ctx.shadowBlur = 8;
    for (const p of list) {
      ctx.globalAlpha = p.a;
      ctx.beginPath(); ctx.arc(p.x, p.y, 9 * k, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.5 * k, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }
  // Where the run was lost: a slow red pulse.
  function drawSpot(spot, now) {
    if (!spot) return;
    const x = (spot[0] + .5) * T, y = (spot[1] + .5) * T, k = (now % 1400) / 1400;
    ctx.save(); ctx.strokeStyle = C.danger; ctx.shadowColor = C.danger; ctx.shadowBlur = 12;
    ctx.globalAlpha = 1 - k; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, T * (.6 + 1.2 * k), 0, TAU); ctx.stroke();
    ctx.globalAlpha = .9; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(x, y, T * .7, 0, TAU); ctx.stroke();
    ctx.restore();
  }

  // ---------- frame ----------
  function draw(f) {
    const { game, cam, now, alpha } = f;
    const z = cam.zoom; st.zoom = z;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = C.bg; ctx.fillRect(0, 0, vw, vh);
    if (!game) return;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (vw / 2 - cam.x * z), dpr * (vh / 2 - cam.y * z));
    const [wx0, wy0] = cam.toWorld(0, 0), [wx1, wy1] = cam.toWorld(vw, vh);
    const x0 = Math.floor(wx0 / T) - 1, y0 = Math.floor(wy0 / T) - 1, x1 = Math.ceil(wx1 / T) + 1, y1 = Math.ceil(wy1 / T) + 1;
    trackCars(game, now);
    drawTerrain(game, x0, y0, x1, y1, z, now);
    drawBuildGrid(game, x0, y0, x1, y1, f, now);
    drawRoadLayer(game, now);
    drawJams(f.jams, 'surface');
    drawFocus(f.focus, now);
    drawCars(game, ['surface', 'tunnel'], alpha, now);
    drawGhosts(now);
    drawHouses(game, now); drawWorks(game, now);
    drawHighways(game, f.mouse && !f.over ? cam.toWorld(f.mouse[0], f.mouse[1]) : null);
    drawJams(f.jams, 'highway');
    drawCars(game, ['highway'], alpha, now);
    drawRingsAndLabels(game, now, z);
    drawSpot(f.spot, now);
    drawPreview(f.preview);
    drawPeers(f.peers);
    drawTutorial(f.tutorial, now);
    // vignette
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = ctx.createRadialGradient(vw / 2, vh / 2, Math.min(vw, vh) * .35, vw / 2, vh / 2, Math.max(vw, vh) * .75);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.5)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, vw, vh);
    if (f.dim) { ctx.fillStyle = `rgba(6,8,16,${f.dim})`; ctx.fillRect(0, 0, vw, vh); }
  }

  return { resize, reset, snapshot, pulse, markNew, draw };
}
