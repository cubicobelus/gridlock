import { Camera } from './render/camera.js';
import { createRenderer } from './render/render.js';
import { T, COLOUR_NAMES, doorTile } from './render/palette.js';
import { createInput } from './input/input.js';
import { createAudio } from './audio/audio.js';
import { createHud } from './ui/hud.js';
import { createScreens } from './ui/screens.js';
import { loadProgress, saveProgress, loadResume, saveResume, clearResume, clearProgress } from './ui/store.js';
import * as sim from './sim/game.js';
import { UNLOCK_DAY as T_UNLOCK } from './tuning.js';
import { createHost, createGuest, hashGame } from './net/session.js';
import { tabsTransport } from './net/transport.js';
import { hostRoom, joinRoom, newCode, cleanCode } from './net/peer.js';

const ui = document.getElementById('ui'), canvas = document.getElementById('c');

function fatal(msg) { ui.innerHTML = `<div class="overlay show"><div class="box"><h2>Can't start</h2><p style="color:#8a92b2;margin:0">${msg}</p></div></div>`; }

const { STEP_MS } = sim;

const cam = new Camera(), renderer = createRenderer(canvas), audio = createAudio();
const progress = loadProgress();
let maps = [], run = null, last = performance.now(), hidden = document.hidden, tipPos = null, soundCount = 0;

// ---------- co-op (P-27) ----------
// Room codes over the internet (net/peer.js: one player hosts, friends join
// with the code or a ?join=CODE link). For trying it on one computer,
// ?coop=host and ?coop=join (and &room=name) link two tabs of this browser.
// Every player action goes through `door`: alone it is sim.act; in co-op the
// session decides when it applies, so every copy of the game stays the same.
const coopParams = new URLSearchParams(location.search);
const coopRole = coopParams.get('coop'), coopRoom = coopParams.get('room') || 'local', joinParam = cleanCode(coopParams.get('join'));
let coop = null, link = null, coopView = null;   // link: { kind: 'room' | 'tabs', code, transport, ready }
const peers = new Map();                          // other players' cursors: id -> { x, y, at }
const door = { ...sim, act: (g, a) => (coop && run && g === run.game && (coop.role === 'host' || run.guest) ? coop.act(a) : sim.act(g, a)) };
const cursorHook = (by, x, y) => peers.set(by, { x, y, at: performance.now() });
const tipTop = (t) => hud.tip(t, innerWidth / 2, 90);

function makeHost(transport) {
  coop = createHost({
    sim, transport, getGame: () => run && run.game, getMapId: () => run && run.mapId, getSpeed: () => (run ? run.speed : 1),
    hooks: { applied: () => input.refreshPreview(), speed: (n) => setSpeed(n), cursor: cursorHook, peer: () => { tipTop('A friend joined'); refreshCoop(); } },
  });
}
function makeGuest(transport) {
  coop = createGuest({
    sim, transport,
    hooks: {
      start: (game, mapId, speed) => { coopView = null; beginRun(game, mapId, { guest: true }); run.speed = speed; roomBadge(); },
      applied: () => input.refreshPreview(),
      speed: (n) => { if (run) run.speed = n; },
      nack: (reason) => { if (reason) tipTop(reason); },
      cursor: cursorHook,
    },
  });
}
function setupTabs() {
  if (coopRole !== 'host' && coopRole !== 'join') return false;
  const transport = tabsTransport(coopRoom);
  link = { kind: 'tabs', code: coopRoom, transport, ready: true };
  if (coopRole === 'host') makeHost(transport); else makeGuest(transport);
  return true;
}
// Close the link. A guest's copy of the game goes with it.
function leaveCoop() {
  if (link) { const t = link.transport; link = null; try { t.close(); } catch (e) { /* already closed */ } }
  const wasGuest = !!(run && run.guest);
  coop = null; peers.clear(); hud.room(null);
  if (wasGuest) run = null;
}
function coopPanel(s) { coopView = s; screens.showCoop(s); }
function friends() { return coop && coop.role === 'host' ? coop.peers.size : 0; }
function roomBadge() {
  if (!link || !run) { hud.room(null); return; }
  if (coop.role === 'host') hud.room(`Room ${link.code} · ${friends() ? (friends() + 1) + ' players' : 'waiting for a friend'}`);
  else hud.room(`Room ${link.code} · playing with the host`);
}
// someone joined or left, or the link changed: update whatever shows it
function refreshCoop(msg, bad) {
  roomBadge();
  if (coopView && coopView.mode === 'hosting' && link) {
    const n = friends();
    coopPanel({ ...coopView, ready: link.ready, msg: msg || (n ? (n === 1 ? '1 friend joined.' : n + ' friends joined.') + (run ? '' : ' Pick a map to start.') : 'Waiting for your friend…'), bad: !!bad });
  } else if (!run && screens.isOpen('maps')) showMapSelect();
}
function hostRoomStart(tries = 0) {
  leaveCoop();
  const code = newCode();
  const transport = hostRoom(code, (kind, info) => {
    if (!link || link.transport !== transport) return;
    if (kind === 'open') { link.ready = true; refreshCoop(); }
    else if (kind === 'taken') { if (tries < 3) hostRoomStart(tries + 1); else { leaveCoop(); coopPanel({ mode: 'menu', msg: 'Could not get a room code. Try again.', bad: true }); } }
    else if (kind === 'lost') { link.lost = true; refreshCoop('Lost the matchmaking server: friends already in can stay, nobody new can join.', true); }
    else if (kind === 'error') refreshCoop(info.reason, true);
    else if (kind === 'leave') { if (coop) coop.leave(info.by); tipTop('A friend left'); refreshCoop(); }
  });
  link = { kind: 'room', code, transport, ready: false };
  makeHost(transport);
  coopPanel({ mode: 'hosting', code, ready: false, inRun: !!run, msg: 'Getting a room code…' });
  if (run) coop.start();
}
function joinRoomStart(raw) {
  const code = cleanCode(raw);
  if (code.length < 4) { coopPanel({ mode: 'menu', code, msg: 'Type the code your friend sent you.', bad: true }); return; }
  if (run && !run.guest) { persistRun(); showMapSelect(); }
  leaveCoop();
  const transport = joinRoom(code, (kind) => {
    if (!link || link.transport !== transport) return;
    if (kind === 'connecting') coopPanel({ mode: 'joining', code, msg: 'Connecting…' });
    else if (kind === 'open') { link.ready = true; if (!run) coopPanel({ mode: 'joining', code, waiting: true, msg: 'Connected. Waiting for the host to pick a map…' }); }
    else if (kind === 'nohost') { leaveCoop(); coopPanel({ mode: 'menu', code, msg: `No game with the code ${code}. Check it with your friend.`, bad: true }); }
    else if (kind === 'failed') { leaveCoop(); coopPanel({ mode: 'menu', code, msg: `Could not reach a game with the code ${code}. Check the code with your friend and try again; some school or work networks block it.`, bad: true }); }
    else if (kind === 'closed') { leaveCoop(); showMapSelect(); coopPanel({ mode: 'menu', code, msg: 'The host left the game.', bad: true }); }
  });
  link = { kind: 'room', code, transport, ready: false };
  makeGuest(transport);
  coop.join();                                    // waits in the link until it opens
}
function openCoop() {
  if (link && coop && coop.role === 'host') coopPanel({ mode: 'hosting', code: link.code, ready: link.ready, inRun: !!run });
  else if (link) coopPanel({ mode: 'joining', code: link.code, waiting: link.ready, msg: link.ready ? 'Connected. Waiting for the host to pick a map…' : 'Connecting…' });
  else coopPanel({ mode: 'menu' });
  if (coopView && coopView.mode === 'hosting') refreshCoop();
}
function closeCoop() { coopView = null; screens.hide('coop'); if (!run) showMapSelect(); }
function stopCoop() { const guestRun = !!(run && run.guest); leaveCoop(); coopView = null; screens.hide('coop'); if (!run || guestRun) showMapSelect(); }
function copyInvite(btn) {
  if (!link) return;
  const url = location.origin + location.pathname + '?join=' + link.code;
  const done = (ok) => { btn.textContent = ok ? 'Copied' : 'Copy failed'; if (!ok && coopView) refreshCoop(url); };
  try { navigator.clipboard.writeText(url).then(() => done(true), () => done(false)); } catch (e) { done(false); }
}

// ---------- maps ----------
// The single-file build (index.html) carries the maps in COMMUTE_MAPS; the
// dev page reads them from maps/.
async function loadMaps() {
  const packed = globalThis.COMMUTE_MAPS;
  const get = async (name) => packed ? packed[name] : (await fetch(`maps/${name}.json`)).json();
  const idx = await get('index');
  const entries = Array.isArray(idx) ? idx : (idx.maps || []);
  const out = [];
  for (const e of entries) {
    const id = typeof e === 'string' ? e : e.id;
    const def = await get(id);
    out.push({ ...def, id, name: def.name || (e && e.name) || id, blurb: def.blurb || (e && e.blurb) || '' });
  }
  return out;
}
const isLocked = i => i > 0 && !progress.unlocked.includes(maps[i].id);
function mapList() { return maps.map((m, i) => ({ id: m.id, name: m.name, blurb: m.blurb, terrain: m.terrain, locked: isLocked(i) })); }
function resumeInfo() {
  const r = loadResume(); if (!r) return null;
  const m = maps.find(x => x.id === r.mapId); return m ? { name: m.name, day: r.day || 1 } : null;
}
function showMapSelect() {
  run = null; renderer.reset(null); hud.show(false); screens.hideAll(); input.cancel(); hud.tip(null);
  screens.showMaps(mapList(), progress, resumeInfo(), coop && coop.role === 'host' && link ? { code: link.code, players: friends() } : null);
}

// ---------- run ----------
function beginRun(game, mapId, { tutorial = false, guest = false } = {}) {
  const mi = maps.findIndex(m => m.id === mapId);
  run = { game, mapId, mapIndex: mi, mapName: maps[mi].name, speed: 1, userSpeed: 1, acc: 0, pickOpen: false, overHandled: false, tutorial, guest, lastDay: game.time.day, warnSec: -1 };
  screens.hideAll(); input.clearHistory(); input.setTool('road'); hud.resetTools();
  cam.setViewport(innerWidth, innerHeight); cam.fit(game.map.w, game.map.h, 70, 90);
  Object.assign(run, { follow: true, refocus: false, camAt: cam.userAt || 0, nh: game.houses.length, nw: game.works.length });
  frameTown(1200);
  renderer.reset(game); audio.resetRun(); hud.show(true); hud.hideTray(false);
  if (coop && coop.role === 'host') coop.start();
  roomBadge();
}

// Auto camera: a run opens on the town, and the view eases out when a new
// building lands outside it. Zooming or panning hands the camera to the
// player; the next building that lands out of view takes it back, once the
// player has left the camera alone for a few seconds. Never mid-stroke, since
// moving the view under a drag would bend the road.
const AUTO_ZOOM_MAX = 2, AUTO_PAD = 3, AUTO_IDLE_MS = 4000, PAD_TOP = 70, PAD_BOTTOM = 90;
const boxOf = b => { const s = b.tier !== undefined ? 2 : 1; return [b.x, b.y, b.x + s, b.y + s]; };
function frameTown(ms) {
  const g = run.game; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of [...g.houses, ...g.works]) {
    const [a, c, d, e] = boxOf(b);
    x0 = Math.min(x0, a); y0 = Math.min(y0, c); x1 = Math.max(x1, d); y1 = Math.max(y1, e);
  }
  if (x0 === Infinity) return;
  const f = cam.frameFor(x0 - AUTO_PAD, y0 - AUTO_PAD, x1 + AUTO_PAD, y1 + AUTO_PAD, PAD_TOP, PAD_BOTTOM, cam.fitZoom * AUTO_ZOOM_MAX);
  if (ms) cam.animateTo(f.x, f.y, f.zoom, ms);
  else { cam.x = f.x; cam.y = f.y; cam.zoom = f.zoom; cam.anim = null; }
}
function autoCam(g, now) {
  if (g.over) return;
  if ((cam.userAt || 0) > run.camAt) { run.camAt = cam.userAt; run.follow = false; }
  const fresh = [...g.houses.slice(run.nh), ...g.works.slice(run.nw)];
  run.nh = g.houses.length; run.nw = g.works.length;
  if (fresh.some(b => { const [a, c, d, e] = boxOf(b); return !cam.shows(a - 1, c - 1, d + 1, e + 1, PAD_TOP, PAD_BOTTOM); })) run.refocus = true;
  if (run.refocus && !input.stroking && (run.follow || now - run.camAt > AUTO_IDLE_MS)) {
    run.refocus = false; run.follow = true; frameTown(1500);
  }
}
function newGame(mapId) { const m = maps.find(x => x.id === mapId); return sim.createGame(m, (Math.random() * 2 ** 31) | 0); }
function startMap(id) { if (guestMode()) return; beginRun(newGame(id), id, { tutorial: maps[0].id === id && !progress.tutorialDone }); }
function continueRun() {
  if (guestMode()) return;
  const r = loadResume(); if (!r) return;
  try { beginRun(sim.load(r.state), r.mapId); } catch (e) { clearResume(); showMapSelect(); }
}
function guestMode() { return !!coop && coop.role === 'guest'; }
function persistRun() {
  if (run && !run.guest && !run.game.over && run.game.started) { try { saveResume(run.mapId, sim.serialize(run.game), run.game.time.day); } catch (e) { /* ignore */ } }
}
function backToMaps() {
  if (run && run.guest) { leaveCoop(); showMapSelect(); return; }   // a guest leaves the game
  persistRun();
  if (coop && coop.role === 'host') coop.speed(0);                  // friends' copies wait, paused
  showMapSelect();
}
function restart() { if (guestMode()) return; const id = run.mapId; clearResume(); beginRun(newGame(id), id); }

function openPause() { if (!run || run.game.over || run.game.offer) return; screens.showPause(progress.volume, !!run.guest); }
function closePause() { screens.hide('pause'); }

function setSpeed(n) {
  if (!run) return;
  if (run.guest) { coop.speed(n); return; }
  run.speed = n; if (n > 0) run.userSpeed = n;
  if (coop && coop.role === 'host') coop.speed(n);
}
function togglePause() { if (!run) return; setSpeed(run.speed > 0 ? 0 : run.userSpeed || 1); if (run.speed === 0) run.userSpeed = run.userSpeed || 1; }

function unlockNext() {
  const n = maps[run.mapIndex + 1]; if (n && !progress.unlocked.includes(n.id)) { progress.unlocked.push(n.id); saveProgress(progress); }
}
function handleOver(g, now) {
  run.overHandled = true; audio.over();
  let newBest = false;
  if (!run.guest) {
    clearResume();
    const b = progress.best[run.mapId] || { days: 0, score: 0 };
    newBest = g.over.day > b.days || g.over.score > b.score;
    progress.best[run.mapId] = { days: Math.max(b.days, g.over.day), score: Math.max(b.score, Math.round(g.over.score)) };
    if (g.over.day >= T_UNLOCK) unlockNext();
    saveProgress(progress);
  }
  const w = g.works.find(x => x.id === g.over.workId);
  if (w) cam.animateTo((w.x + 1) * T, (w.y + 1) * T, Math.max(cam.zoom, (cam.fitZoom || 1) * 1.8), 1400, 0.5, 0.3);
  const why = w ? `The ${COLOUR_NAMES[w.colour] ? COLOUR_NAMES[w.colour].toLowerCase() : ''} workplace filled up.` : 'A workplace filled up.';
  const cause = sim.lossReason(g, g.over.workId);
  run.spot = cause.spot;
  if (cause.spot && w) {
    // frame both the workplace and the spot to look at
    const sx = (cause.spot[0] + .5) * T, sy = (cause.spot[1] + .5) * T, wx = (w.x + 1) * T, wy = (w.y + 1) * T;
    const span = Math.max(Math.abs(sx - wx) / (innerWidth * .6), Math.abs(sy - wy) / (innerHeight * .5), 1e-3);
    cam.animateTo((sx + wx) / 2, (sy + wy) / 2, Math.min(Math.max(cam.zoom, (cam.fitZoom || 1) * 1.8), 1 / span), 1400, 0.5, 0.3);
  }
  run.overInfo = { days: g.over.day, score: g.over.score, why, cause: cause.text, best: newBest, guest: !!run.guest };
  run.overAt = now + 1500;
}

function handleEvents(g, now) {
  for (const e of sim.drainEvents(g)) {
    if (e.type === 'arrive') { audio.arrive(e.colour); renderer.pulse(e.workId, now); }
    else if (e.type === 'spawn') { audio.spawn(e.newColour); if (e.kind === 'work' && e.newColour) renderer.markNew(e.id); }
    else if (e.type === 'warn') audio.warn(e.level);
    else if (e.type === 'placed') audio.thunk();
    else if (e.type === 'upgrade') renderer.pulse(e.workId, now);
    else if (e.type === 'day') { if (e.day > T_UNLOCK && run.mapIndex >= 0 && !run.guest) unlockNext(); }
  }
}

function tick(dt, now) {
  const g = run.game, modal = screens.anyModal();
  if (g.offer && !run.pickOpen) { run.pickOpen = true; screens.showPick(g); audio.card(); input.cancel(); }
  else if (!g.offer && run.pickOpen) { run.pickOpen = false; screens.hide('pick'); }
  if (run.tutorial && (g.started || g.links.length)) { run.tutorial = false; progress.tutorialDone = true; saveProgress(progress); }

  let steps = 0, live;
  if (run.guest) {
    live = guestSteps(dt);
    if (run.game !== g) return;          // the host sent a new game; draw it next frame
  } else {
    live = !hidden && !modal && !g.offer && !g.over && g.started && run.speed > 0;
    if (live) {
      run.acc = Math.min(run.acc + dt, 250);
      while (run.acc >= STEP_MS) { run.acc -= STEP_MS; steps += run.speed; }
      if (steps) {
        renderer.snapshot(g);
        for (let i = 0; i < steps; i++) { sim.step(g); if (g.over || g.offer) break; }
      }
    } else run.acc = 0;
    if (coop && coop.role === 'host') coop.afterSteps();
  }
  run.alpha = live ? run.acc / STEP_MS : 1;
  handleEvents(g, now);
  autoCam(g, now);

  if (g.time.day !== run.lastDay) { run.lastDay = g.time.day; }
  if (g.over && !run.overHandled) handleOver(g, now);
  if (run.overInfo && now >= run.overAt) { screens.showOver(run.overInfo); run.overInfo = null; hud.hideTray(true); }

  // warning pulses and hum
  let maxRing = 0; for (const w of g.works) if (w.ring > maxRing) maxRing = w.ring;
  const sec = Math.floor(now / 1000);
  if (live && maxRing > 0.75 && sec !== run.warnSec && sec % (maxRing > 0.9 ? 2 : 3) === 0) audio.warn(maxRing > 0.9 ? 2 : 1);
  run.warnSec = sec;
  audio.hum(g.cars.length, !g.over && g.started && !modal);
}

// A guest runs its copy at the host's speed on its own clock, never past the
// last step the host reported, and catches up quickly when it falls behind.
function guestSteps(dt) {
  const g = run.game, live = !hidden && !g.over && run.speed > 0;
  let budget = 0;
  if (live) { run.acc = Math.min(run.acc + dt, 250); while (run.acc >= STEP_MS) { run.acc -= STEP_MS; budget += run.speed; } } else run.acc = 0;
  const behind = coop.behind();
  if (behind > 8) budget += Math.min(600, behind - 4);
  if (budget) renderer.snapshot(g);
  coop.pump(budget);
  return live && coop.behind() > 0;
}

// Pointing at a workplace shows where its commuters come from and how their trips go.
function hoverWork(g) {
  const none = () => { hud.info(null); return null; };
  if (g.over) { hud.info(null); return sim.workInfo(g, g.over.workId); } // after a loss: show the lost workplace's trips
  if (input.drawing || screens.anyModal() || !input.hasMouse) return none();
  const [mx, my] = input.mouse, [tx, ty] = cam.tileAt(mx, my);
  const w = g.works.find(o => tx >= o.x && tx <= o.x + 1 && ty >= o.y && ty <= o.y + 1);
  if (!w) { const h = g.houses.find(o => o.x === tx && o.y === ty); return h ? hoverHouse(g, h, mx, my) || none() : none(); }
  const fo = sim.workInfo(g, w.id);
  if (!fo) return none();
  const name = COLOUR_NAMES[fo.colour] || '';
  const cars = (n) => `${n} car${n === 1 ? '' : 's'}`, way = fo.way ? ` · ${fo.way} on the way` : '';
  const lines = [`<b>${name} workplace</b>`, `Wants a car every ${Math.round(fo.every * 10) / 10} s · ${fo.trips} done`,
    fo.waiting ? `Waiting for ${cars(fo.waiting)}${way}` : `Nothing waiting · ${fo.stored} of ${fo.storeMax} stored${way}`];
  if (fo.avg != null) {
    const r = fo.avg / Math.max(0.5, fo.ideal);
    lines.push(`Trips take ${Math.round(fo.avg)} s, a good route ~${Math.round(fo.ideal)} s` + (r >= 1.6 ? ` <span class="bad">(${r.toFixed(1)}x)</span>` : ''));
  }
  if (fo.noRoad) lines.push(`<span class="bad">${fo.noRoad} house${fo.noRoad === 1 ? ' has' : 's have'} no road yet</span>`);
  if (fo.apart) lines.push(`<span class="bad">${fo.apart} house${fo.apart === 1 ? ' is' : 's are'} on roads that reach no ${name.toLowerCase()} workplace</span>`);
  if (fo.elsewhere) lines.push(`${fo.elsewhere} house${fo.elsewhere === 1 ? '' : 's'} can only reach other ${name.toLowerCase()} workplaces`);
  hud.info(lines.join('<br>'), mx, my);
  return fo;
}
// Pointing at a house shows the workplace it goes to and how its last trip went.
function hoverHouse(g, h, mx, my) {
  const fo = sim.houseInfo(g, h.id);
  if (!fo) return null;
  const name = COLOUR_NAMES[fo.colour] || '';
  const where = { out: 'On the way to work', work: 'At work', back: 'On the way home', home: 'At home' }[fo.where];
  const lines = [`<b>${name} house</b>`, where];
  if (!fo.road) lines.push(`<span class="bad">No road at its door yet</span>`);
  else if (!fo.work) lines.push(`<span class="bad">Its roads reach no ${name.toLowerCase()} workplace</span>`);
  if (fo.dur != null) {
    const r = fo.dur / Math.max(0.5, fo.ideal);
    lines.push(`Last trip took ${Math.round(fo.dur)} s, a good route ~${Math.round(fo.ideal)} s` + (r >= 1.6 ? ` <span class="bad">(${r.toFixed(1)}x)</span>` : ''));
  }
  hud.info(lines.join('<br>'), mx, my);
  return { kind: 'house', ...fo };
}

// co-op cursors: send ours ten times a second when it moved; show others', fading after 3 s still
let cursorSent = 0, cursorLast = '';
function peerCursors(now) {
  if (input.hasMouse && now - cursorSent > 100) {
    const [x, y] = cam.toWorld(input.mouse[0], input.mouse[1]), key = Math.round(x) + ',' + Math.round(y);
    if (key !== cursorLast) { coop.cursor(Math.round(x), Math.round(y)); cursorLast = key; cursorSent = now; }
  }
  const out = [];
  for (const [id, p] of peers) { const age = now - p.at; if (age > 6000) peers.delete(id); else out.push({ x: p.x, y: p.y, a: age < 3000 ? 1 : 1 - (age - 3000) / 3000 }); }
  return out;
}
function frame(now) {
  const dt = Math.min(100, now - last); last = now;
  // The camera holds still while a button is held on the map: a camera easing
  // (the opening zoom, the auto camera) moved the map under the cursor, so a road
  // drawn in the first second of a run bent or stopped short. It carries on after.
  if (!input.stroking) cam.update(dt);
  if (!run && coop && coop.role === 'guest') coop.pump(0);   // the host's game arrives
  if (run) {
    tick(dt, now);
    hud.update(run.game, { speed: run.speed, tool: input.tool });
    const g = run.game;
    const focus = hoverWork(g);
    renderer.draw({
      game: g, cam, now, alpha: run.alpha, preview: input.preview, drawing: input.drawing, mouse: input.mouse,
      jams: g.started ? sim.jams(g) : null, focus, spot: g.over ? run.spot : null,
      tutorial: run.tutorial && g.houses.length && g.works.length ? { from: doorTile(g.houses[0], false), to: doorTile(g.works[0], true) } : null,
      peers: coop ? peerCursors(now) : null,
    });
  } else renderer.draw({ game: null, cam, now, alpha: 1 });
  requestAnimationFrame(frame);
}

// ---------- wiring ----------
const hud = createHud(ui, {
  speed: n => { audio.click(); setSpeed(n); },
  tool: t => { audio.click(); input.setTool(t); },
  menu: () => { audio.click(); if (screens.isOpen('pause')) closePause(); else openPause(); },
});
const screens = createScreens(ui, {
  startMap, continueRun, backToMaps, restart,
  coop: openCoop, coopHost: () => hostRoomStart(), coopJoin: (c) => joinRoomStart(c), coopClose: closeCoop, coopStop: stopCoop, coopCopy: copyInvite,
  pick: i => { if (!run || !run.game.offer) return; const r = door.act(run.game, { type: 'pick', index: i }); if (r.ok) { handleEvents(run.game, performance.now()); input.refreshPreview(); } },
  resume: closePause,
  volume: v => { progress.volume = v; audio.setVolume(v); saveProgress(progress); },
  retry: () => { restart(); },
  resetProgress: () => { clearProgress(); Object.assign(progress, { best: {}, unlocked: [], tutorialDone: false }); showMapSelect(); },
  click: () => audio.click(),
});
const input = createInput({
  canvas, cam, sim: door, getGame: () => run && run.game,
  hooks: {
    gesture: () => audio.unlock(),
    active: () => !!run && !run.game.over && !run.game.offer && !screens.anyModal(),
    build: k => { if (k === 'tick') audio.tick(soundCount++); else audio.untick(); },
    tip: (t, x, y) => hud.tip(t, x, y),
    changed: () => {},
  },
});
audio.setVolume(progress.volume);

function onResize() {
  const [w, h] = renderer.resize(); cam.setViewport(w, h);
  if (run) { cam.fit(run.game.map.w, run.game.map.h, PAD_TOP, PAD_BOTTOM); if (run.follow) frameTown(0); }
}
addEventListener('resize', onResize);
document.addEventListener('visibilitychange', () => { hidden = document.hidden; audio.setHidden(hidden); last = performance.now(); if (hidden) persistRun(); });
addEventListener('pagehide', persistRun);
addEventListener('pointerdown', () => audio.unlock(), { capture: true });
addEventListener('keydown', () => audio.unlock(), { capture: true });

addEventListener('keydown', e => {
  if (e.target && e.target.tagName === 'INPUT' && e.key !== 'Escape') return;
  const k = e.key;
  if (!run) return;
  if (k === 'Escape' && input.pendingLine && !screens.anyModal()) { input.cancel(); return; }
  if (k === 'Escape') { if (screens.isOpen('how')) screens.hide('how'); else if (screens.isOpen('pause')) closePause(); else openPause(); return; }
  if (screens.isOpen('pick')) { if (['1', '2', '3'].includes(k)) screens.showPick && document.querySelectorAll('#pick .card')[+k - 1]?.click(); return; }
  if (screens.anyModal() || run.game.over) return;
  if (k === ' ') { e.preventDefault(); if (!e.repeat) { input.state.space = true; input.state.spaceUsed = false; canvas.classList.add('grab'); } }
  else if (k === '1') setSpeed(1); else if (k === '2') setSpeed(2); else if (k === '3') setSpeed(4);
  else if (k === 'r' || k === 'R') input.setTool('road');
  else if (k === 'e' || k === 'E') input.setTool('erase');
  else if ((k === 'z' || k === 'Z') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); input.undo(); }
});
addEventListener('keyup', e => {
  if (e.key === ' ' && input.state.space) {
    input.state.space = false; canvas.classList.remove('grab');
    if (!input.state.spaceUsed && run && !screens.anyModal() && !run.game.over) togglePause();
  }
});

// ---------- boot ----------
onResize();
try { maps = await loadMaps(); } catch (e) { fatal('The maps could not be loaded.'); throw e; }
if (!maps.length) fatal('No maps found.');
else {
  // First time ever: drop straight into the first map with the tutorial hand,
  // no map select. After that the game opens on map select.
  if (joinParam) {                                                        // an invite link
    history.replaceState(null, '', location.pathname);                    // a later reload starts fresh
    showMapSelect(); joinRoomStart(joinParam);
  }
  else if (setupTabs() && coop.role === 'guest') { screens.hideAll(); tipTop('Waiting for the host…'); coop.join(); }
  else if (!progress.tutorialDone && !coop) startMap(maps[0].id); else showMapSelect();
  requestAnimationFrame(frame);
}
window.__commute = { get run() { return run; }, get coop() { return coop; }, get link() { return link; }, hostRoomStart, joinRoomStart, leaveCoop, sim, cam, input, maps, progress, startMap, openPause, hashGame };
