import { CARD } from './icons.js';
import { dayName, fmtNum } from './hud.js';
import { C } from '../render/palette.js';
import { WEEKLY_ROAD as WEEKLY } from '../tuning.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const HOW = [
  ['Roads', 'Drag to draw road from a house to a workplace of the same colour. Cars drive on their own. You only have so many road tiles, and erasing gives them back.'],
  ['Houses and workplaces', 'Each house sends a car to a workplace of its colour, then home. Match them by colour and by the mark in the middle.'],
  ['Dots and rings', 'Every workplace asks for a car every 11 s (slower on Sprawl, where towns are far apart), a little more often each day; point at one to see its time. Each ask adds a dot, and a car arriving clears one. A car that arrives with no dot to clear is stored (up to three, shown along the bottom) and covers the next ask. More than nine dots and the ring starts to fill; it drains once they are cleared. Over three quarters it turns red and pulses. A full ring ends the run.'],
  ['Days', 'A new building shows up every day. Last as many days as you can. Your score counts quick trips more.'],
  ['Cards', 'On the first trip, then every Sunday, pick one of three cards. Each gives a tool or road. A red line is a catch.'],
  ['Traffic light', 'Click a crossing. It turns green for whichever side has cars waiting, with a short stop between.'],
  ['Roundabout', 'Click the middle of a crossing. Needs a 3 by 3 area with no buildings. Steady flow for busy junctions.'],
  ['Bridge', 'Drag from land across 1 to 4 tiles of water to land on the other side.'],
  ['Tunnel', 'Drag from land under up to 6 tiles of hill or water. Cars go underground and the surface stays free.'],
  ['Priority sign', 'Click a crossing. Cars on the road it points along never stop there; the side roads stop and wait for a gap. Click it again to turn it to the other road.'],
  ['One-way street', 'Drag along a road: cars may then only drive it the way you dragged. Drag the other way to turn it round, or the same way again to make it two-way. Cars must always have a way back, so one-ways go on loops.'],
  ['Fast lane', 'Drag along a road to make cars drive it faster. Drag over it again to take it off. Good for a long busy stretch.'],
  ['Highway', 'Click where it starts, then click where it ends (or drag): any angle, 4 to 20 tiles. It passes over everything and joins roads only at its two ends. Right click cancels.'],
];
const KEYS = 'Left-drag draws, right-drag erases. With the erase tool (E), drag a box to clear everything inside it. Scroll to zoom, middle-drag or Space-drag to pan. Space pause, 1 2 3 speed, R road, E erase, Ctrl+Z undo, Esc menu.';

export function paintPreview(canvas, terrain) {
  const h = terrain.length, w = terrain[0].length, k = 4;
  canvas.width = w * k; canvas.height = h * k;
  const g = canvas.getContext('2d');
  const col = { '.': '#121830', '#': '#080b16', p: '#14342c', '~': '#10305a', '^': '#222c4a' };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { g.fillStyle = col[terrain[y][x]] || C.bg; g.fillRect(x * k, y * k, k, k); }
}

// cb: resetProgress startMap(id) continueRun() pick(i) resume() restart() backToMaps() volume(v) retry() click()
export function createScreens(root, cb) {
  const mk = (id, cls = '') => { const d = document.createElement('div'); d.className = 'overlay ' + cls; d.id = id; root.appendChild(d); return d; };
  const maps = mk('maps'), pick = mk('pick'), pause = mk('pause'), how = mk('how'), over = mk('over', 'clear over');
  let howFrom = null;
  const all = { maps, pick, pause, how, over };
  const show = (el, on) => el.classList.toggle('show', on);
  const btn = (el, sel, fn) => el.querySelectorAll(sel).forEach(b => b.addEventListener('click', e => { cb.click(); fn(b, e); }));

  function showMaps(list, progress, resume) {
    maps.innerHTML = `
      <div class="ohead"><h1>Gridlock</h1><p>Pick a map</p></div>
      ${resume ? `<div class="cont"><span>${esc(resume.name)} · Day ${resume.day}</span><button class="btn main" id="cont">Continue</button></div>` : ''}
      <div class="maps">${list.map((m, i) => `
        <div class="mapcard ${m.locked ? 'locked' : ''}" data-id="${esc(m.id)}">
          <canvas></canvas><h2>${esc(m.name)}</h2><p class="blurb">${esc(m.blurb)}</p>
          <div class="best">${m.locked ? 'Last 25 days on ' + esc(list[i - 1].name) + ' to unlock' : (progress.best[m.id] ? `Best ${progress.best[m.id].days} days · ${fmtNum(progress.best[m.id].score)}` : 'Not played yet')}</div>
        </div>`).join('')}</div>
      <div class="links"><button id="howlink">How to play</button><button id="resetlink">Reset progress</button></div>
      <div class="credit">A GAME BY CUBICOBELUS</div>`;
    maps.querySelectorAll('.mapcard').forEach((el, i) => {
      paintPreview(el.querySelector('canvas'), list[i].terrain);
      if (!list[i].locked) el.addEventListener('click', () => { cb.click(); cb.startMap(list[i].id); });
    });
    const c = maps.querySelector('#cont'); if (c) c.addEventListener('click', () => { cb.click(); cb.continueRun(); });
    maps.querySelector('#howlink').addEventListener('click', () => { cb.click(); showHow('maps'); });
    maps.querySelector('#resetlink').addEventListener('click', () => { if (confirm('Reset all progress? This clears your best scores, unlocked maps and any saved run.')) cb.resetProgress(); });
    show(maps, true);
  }

  function showPick(game) {
    const t = game.time;
    pick.innerHTML = `<div class="ohead"><h1>Pick a card</h1><p>${dayName(t.weekday)} · day ${t.day}${t.weekday === 6 ? ' · +' + WEEKLY + ' road this week' : ''}</p></div>
      <div class="cards">${game.offer.map((o, i) => `
        <button class="card" data-i="${i}">${CARD[o.tool] || CARD.road}<h2>${esc(o.title)}</h2><div class="give">${esc(o.give)}</div>${o.downside ? `<div class="cost">${esc(o.downside)}</div>` : ''}</button>`).join('')}</div>`;
    btn(pick, '.card', b => cb.pick(+b.dataset.i));
    show(pick, true);
  }

  function showPause(vol) {
    pause.innerHTML = `<div class="box"><h2>Paused</h2>
      <button class="btn main" data-a="resume">Resume</button>
      <button class="btn" data-a="restart">Restart</button>
      <button class="btn" data-a="how">How to play</button>
      <button class="btn" data-a="maps">Back to maps</button>
      <label class="vol">Volume<input type="range" min="0" max="100" value="${Math.round(vol * 100)}" id="vol"></label></div>`;
    btn(pause, '[data-a]', b => { const a = b.dataset.a; if (a === 'resume') cb.resume(); else if (a === 'restart') cb.restart(); else if (a === 'how') showHow('pause'); else cb.backToMaps(); });
    pause.querySelector('#vol').addEventListener('input', e => cb.volume(+e.target.value / 100));
    show(pause, true);
  }

  function showHow(from) {
    howFrom = from;
    how.innerHTML = `<div class="box how"><h2>How to play</h2>
      ${HOW.map(([h, p]) => `<div><h3>${h}</h3><p>${p}</p></div>`).join('')}
      <div><h3>Controls</h3><p class="k">${KEYS}</p></div>
      <button class="btn main" id="howback">Back</button></div>`;
    how.querySelector('#howback').addEventListener('click', () => { cb.click(); hideHow(); });
    show(how, true); if (from === 'pause') show(pause, false);
  }
  function hideHow() { show(how, false); if (howFrom === 'pause') show(pause, true); howFrom = null; }

  function showOver(info) {
    over.innerHTML = `<div class="box"><div class="big">${info.days}<small>${info.days === 1 ? 'day' : 'days'}</small></div>
      <div class="sc">Score ${fmtNum(info.score)}</div>
      <div class="why">${info.best ? 'New best. ' : ''}${esc(info.why)}</div>
      ${info.cause ? `<div class="cause">${esc(info.cause)}</div>` : ''}
      <div class="row"><button class="btn main" data-a="retry">Retry</button><button class="btn" data-a="maps">Maps</button></div></div>`;
    btn(over, '[data-a]', b => (b.dataset.a === 'retry' ? cb.retry() : cb.backToMaps()));
    show(over, true);
  }

  return {
    showMaps, showPick, showPause, showHow, showOver,
    hide(name) { if (name === 'how') hideHow(); else show(all[name], false); },
    hideAll() { for (const k in all) show(all[k], false); howFrom = null; },
    isOpen(name) { return all[name].classList.contains('show'); },
    anyModal() { return ['pick', 'pause', 'how'].some(k => all[k].classList.contains('show')); },
  };
}
