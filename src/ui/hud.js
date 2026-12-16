import { TRAY, PLAY, GEAR, LABEL } from './icons.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const dayName = i => DAYS[((i % 7) + 7) % 7];
export function fmtTime(s) { if (!(s > 0)) return '0:00'; s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
export const fmtNum = n => Math.round(n || 0).toLocaleString('en-US');
const TOOLS = ['road', 'light', 'roundabout', 'sign', 'bridge', 'tunnel', 'highway', 'oneway', 'fast'];

// h: { speed(n), tool(name), menu() }
export function createHud(root, h) {
  root.insertAdjacentHTML('beforeend', `
  <div class="panel tl hidden" id="tl">
    <div class="day">
      <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="15" fill="none" stroke="rgba(255,255,255,.1)" stroke-width="2"/><circle id="pie" cx="17" cy="17" r="7" fill="none" stroke="#fff1c1" stroke-width="14" stroke-dasharray="0 44" transform="rotate(-90 17 17)" opacity=".85"/></svg>
      <div><div class="dname" id="dname">Monday</div><div class="dnum" id="dnum">Day 1</div></div>
    </div>
    <div class="speed"><button data-s="0" aria-label="Pause">${PLAY}</button><button data-s="1">1×</button><button data-s="2">2×</button><button data-s="4">4×</button><button id="gear" aria-label="Menu">${GEAR}</button></div>
  </div>
  <div class="panel tr hidden" id="tr">
    <div class="stat"><span class="lbl">Avg commute</span><span class="val" id="avg">0:00</span></div>
    <div class="stat"><span class="lbl">Score</span><span class="val" id="score">0</span></div>
  </div>
  <div class="panel tray hidden" id="tray"></div>
  <div class="panel room hidden" id="room"></div>
  <div class="tip hidden" id="tip"></div>
  <div class="info hidden" id="info"></div>`);
  const $ = id => root.querySelector('#' + id);
  const tl = $('tl'), tr = $('tr'), tray = $('tray'), tipEl = $('tip'), infoEl = $('info');
  const cache = {};
  const set = (k, el, v, fn) => { if (cache[k] !== v) { cache[k] = v; fn ? fn(el, v) : (el.textContent = v); } };
  tl.querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => h.speed(+b.dataset.s)));
  $('gear').addEventListener('click', () => h.menu());
  let shown = [], seen = new Set(['road']);

  function buildTray(game) {
    for (const t of TOOLS) if (game.inventory[t] > 0) seen.add(t);
    const list = TOOLS.filter(t => seen.has(t));
    if (list.join() === shown.join() && tray.childElementCount) return;
    shown = list;
    tray.innerHTML = list.map(t => `<button class="tool" data-t="${t}" aria-label="${LABEL[t]}" title="${LABEL[t]}">${TRAY[t]}<span class="n" data-n="${t}">0</span></button>`).join('')
      + `<div class="sep"></div><button class="tool" data-t="erase" aria-label="Erase" title="Erase">${TRAY.erase}<span class="n">&nbsp;</span></button>`;
    tray.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => h.tool(b.dataset.t)));
    cache.tool = null; for (const k in cache) if (k[0] === 'n') delete cache[k];
  }

  return {
    show(on) { for (const e of [tl, tr, tray]) e.classList.toggle('hidden', !on); if (!on) { tipEl.classList.add('hidden'); infoEl.classList.add('hidden'); } },
    hideTray(on) { tray.classList.toggle('hidden', on); },
    resetTools() { seen = new Set(['road']); shown = []; tray.innerHTML = ''; for (const k in cache) delete cache[k]; },
    update(game, s) {
      const t = game.time;
      set('dn', $('dname'), dayName(t.weekday));
      set('d', $('dnum'), 'Day ' + t.day);
      set('pie', $('pie'), Math.round(t.dayFrac * 88), (e, v) => e.setAttribute('stroke-dasharray', `${v / 2} 44`));
      set('av', $('avg'), game.trips > 0 ? fmtTime(game.avgCommute) : '–');
      set('sc', $('score'), fmtNum(game.score));
      set('sp', tl, s.speed, (e, v) => e.querySelectorAll('[data-s]').forEach(b => b.classList.toggle('on', +b.dataset.s === v)));
      buildTray(game);
      for (const t2 of shown) {
        const n = game.inventory[t2] | 0, btn = tray.querySelector(`[data-t="${t2}"]`);
        set('n' + t2, btn, n, (e, v) => { e.querySelector('.n').textContent = v; e.classList.toggle('empty', v <= 0); });
      }
      set('tool', tray, s.tool, (e, v) => e.querySelectorAll('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === v)));
    },
    // card for the workplace under the mouse; html is built from numbers only
    info(html, x, y) {
      if (!html) { if (cache.info !== null) { cache.info = null; infoEl.classList.add('hidden'); } return; }
      if (cache.info !== html) { cache.info = html; infoEl.innerHTML = html; }
      infoEl.classList.remove('hidden');
      const w = infoEl.offsetWidth || 200, h = infoEl.offsetHeight || 80;
      infoEl.style.left = Math.max(8, Math.min(innerWidth - w - 24, x)) + 'px';
      infoEl.style.top = Math.max(8, Math.min(innerHeight - h - 24, y)) + 'px';
    },
    // co-op: the room code and who is in (text only), or null to hide
    room(text) { const el = $('room'); if (!text) { el.classList.add('hidden'); return; } el.textContent = text; el.classList.remove('hidden'); },
    tip(text, x, y) {
      if (!text) { tipEl.classList.add('hidden'); return; }
      tipEl.textContent = text; tipEl.classList.remove('hidden');
      const w = tipEl.offsetWidth || 120;
      tipEl.style.left = Math.max(8, Math.min(innerWidth - w - 24, x)) + 'px'; tipEl.style.top = Math.max(8, y) + 'px';
    },
  };
}
