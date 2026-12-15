// One step of the whole sim; actions; serialise / load. No DOM, deterministic.
import * as T from '../tuning.js';
import { makeRng } from './rng.js';
import {
  RT, setRT, makeRT, rebuildIndex, addBuilding, computeReach, spawnDay, fireTriggers,
} from './world.js';
import { rebuildAdj, runAction } from './roads.js';
import { refreshGraph, trafficStep } from './traffic.js';
import { demandStep } from './demand.js';
import * as insight from './insight.js';
import { openOffer, checkPick, applyPick } from './cards.js';

export const STEP_MS = T.STEP_MS;

function initRuntime(game) {
  // saves from before the one-way, sign and fast lane tools (2026-11-25)
  for (const k of ['oneway', 'sign', 'fast']) if (!(game.inventory[k] >= 0)) game.inventory[k] = 0;
  if (!game.signs) game.signs = [];
  setRT(game, makeRT());
  rebuildIndex(game);
  rebuildAdj(game);
  RT(game).reach = computeReach(game);
  refreshGraph(game);
}

function afterChange(game) {
  rebuildIndex(game);
  rebuildAdj(game);
  refreshGraph(game);
}

export function createGame(map, seed, opts = {}) {
  const [w, h] = map.size;
  if (map.terrain.length !== h || map.terrain.some((r) => r.length !== w)) throw new Error('map terrain does not match size');
  const game = {
    v: 1,
    seed,
    mapId: map.id || String(map.name).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    started: false,
    time: { step: 0, day: 1, dayFrac: 0, weekday: 0 },
    map: { w, h, terrain: map.terrain.slice() },
    def: {
      name: map.name, blurb: map.blurb, mainTool: map.mainTool,
      zones: JSON.parse(JSON.stringify(map.zones || [])),
      triggers: JSON.parse(JSON.stringify(map.triggers || [])),
      pool: map.pool ? map.pool.slice() : null,
      askScale: map.askScale || 1, // a map with far-apart towns asks more slowly
    },
    links: [], tunnels: [], highways: [], bridges: [], lights: [], roundabouts: [], signs: [],
    houses: [], works: [], cars: [], launch: [],
    inventory: { road: map.startRoad !== undefined ? map.startRoad : T.START_ROAD, light: 0, roundabout: 0, bridge: 0, tunnel: 0, highway: 0, oneway: 0, sign: 0, fast: 0 },
    offer: null,
    score: 0, trips: 0, avgCommute: 0, tripSum: 0,
    over: null,
    colours: [],
    paid: {},
    rng: makeRng(seed),
    nextId: 1,
    events: [],
    forced: [],
    offersGiven: 0,
    boostUntil: 0,
    spawn: { done: {} },
    edgeWait: {},
    waitSnap: {},
    stats: { reroutes: 0, gridlock: 0, stranded: 0, maxIdle: 0 },
    opts: { noOver: !!opts.noOver, noSpawn: !!opts.noSpawn, flood: !!opts.flood },
  };
  if (opts.inventory) Object.assign(game.inventory, opts.inventory);
  setRT(game, makeRT());
  rebuildIndex(game);
  rebuildAdj(game);
  RT(game).reach = computeReach(game);
  const s = map.start;
  addBuilding(game, 'house', 'amber', s.house.x, s.house.y, s.house.door, 0);
  addBuilding(game, 'work', 'amber', s.work.x, s.work.y, s.work.door, 0);
  // The first workplace wants a trip the moment the player connects it, so the
  // first road is rewarded straight away (no new-workplace delay).
  game.works[0].born = -T.secs(T.NEW_WORK_DELAY_S);
  game.works[0].demand = 1;
  refreshGraph(game);
  fireTriggers(game, 1, (t) => game.forced.push(t));
  return game;
}

export function step(game) {
  if (game.over || !game.started || game.offer) return;
  const st = ++game.time.step;
  const day = Math.floor(st / T.STEPS_PER_DAY) + 1;
  game.time.dayFrac = (st % T.STEPS_PER_DAY) / T.STEPS_PER_DAY;
  if (st % T.WAIT_SNAP_EVERY === 0) game.waitSnap = Object.assign({}, game.edgeWait);
  if (day !== game.time.day) {
    game.time.day = day;
    game.time.weekday = (day - 1) % 7;
    game.events.push({ type: 'day', day });
    if (!game.opts.noSpawn) spawnDay(game, (tool) => game.forced.push(tool));
    else fireTriggers(game, day, (tool) => game.forced.push(tool));
    if (game.time.weekday === 6) { game.inventory.road += T.WEEKLY_ROAD; game.events.push({ type: 'weekly', road: T.WEEKLY_ROAD }); openOffer(game); }
  }
  demandStep(game);
  if (game.over) return;
  trafficStep(game);
  if (game.trips > 0 && game.offersGiven === 0 && !game.offer) openOffer(game);
}

function result(r) { return r.ok ? { ok: true } : { ok: false, reason: r.reason }; }

export function canAct(game, action) {
  if (!action || typeof action !== 'object') return { ok: false, reason: 'Unknown action' };
  if (game.over) return { ok: false, reason: 'The run is over' };
  if (action.type === 'pick') return result(checkPick(game, action.index));
  const r = runAction(game, action, false);
  if (r === null) return { ok: false, reason: 'Unknown action' };
  return result(r);
}

export function act(game, action) {
  const c = canAct(game, action);
  if (!c.ok) return c;
  if (action.type === 'pick') {
    applyPick(game, action.index);
    return { ok: true };
  }
  runAction(game, action, true);
  afterChange(game);
  return { ok: true };
}

export function drainEvents(game) {
  const e = game.events;
  game.events = [];
  return e;
}

export function serialize(game) {
  return JSON.stringify(game);
}

export function load(text) {
  const game = JSON.parse(text);
  initRuntime(game);
  return game;
}

// player-facing traffic insight (read-only, runtime only)
export const jams = (game) => insight.jams(game);
export const workInfo = (game, wid) => insight.workInfo(game, wid);
export const houseInfo = (game, hid) => insight.houseInfo(game, hid);
export const onTheWay = (game) => insight.onTheWay(game);
export const lossReason = (game, wid) => insight.lossReason(game, wid);
