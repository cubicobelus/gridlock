// Offers, pools, triggers and downsides.
import * as T from '../tuning.js';
import { rnd, rint, shuffle } from './rng.js';
import { spawnAhead } from './world.js';

const NAMES = {
  light: 'Traffic light', roundabout: 'Roundabout', bridge: 'Bridge', tunnel: 'Tunnel',
  highway: 'Highway', oneway: 'One-way street', sign: 'Priority sign', fast: 'Fast lane', road: 'Road pack',
};
const LOWER = {
  light: 'traffic light', roundabout: 'roundabout', bridge: 'bridge', tunnel: 'tunnel', highway: 'highway',
  oneway: 'one-way tile', sign: 'priority sign', fast: 'fast lane tile',
};
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

// Tools that may show up on this map (without the road pack).
export function poolFor(def, terrain) {
  if (def.pool) return def.pool.filter((t) => t !== 'road');
  const text = terrain.join('');
  const water = text.includes('~'), hill = text.includes('^');
  const pool = ['light', 'roundabout', 'highway'];
  if (water) pool.push('bridge');
  if (hill || water) pool.push('tunnel');
  pool.push('oneway', 'sign', 'fast');
  return pool;
}

// A card's road rolls around the base (two small dice, so middle values are
// likelier; the average stays the base). Without an rng it is the base.
export function rollRoad(base, rng) {
  if (!rng || !base) return base;
  const span = base * T.CARD_ROLL;
  return Math.max(1, base + Math.round((rnd(rng) + rnd(rng) - 1) * span));
}

export function makeCard(tool, rng) {
  if (tool === 'road') {
    const road = rollRoad(T.CARD_ROAD.road, rng);
    return { tool: 'road', road, title: NAMES.road, give: '+' + road + ' road', downside: null };
  }
  const road = rollRoad(T.CARD_ROAD[tool], rng);
  const n = T.CARD_COUNT[tool] || 1;
  const what = tool === 'highway' ? 'Highway with 2 ramps' : plural(n, LOWER[tool]);
  const give = what + (road ? ' + ' + road + ' road' : '');
  const card = { tool, road, title: NAMES[tool], give, downside: null };
  if (n !== 1) card.n = n;
  return card;
}

function downsideA() {
  return {
    tool: 'road', road: T.DOWNSIDE_A_ROAD, title: 'Road surge', give: '+' + T.DOWNSIDE_A_ROAD + ' road',
    downside: 'Demand +15% for ' + T.DOWNSIDE_A_DAYS + ' days', kind: 'A',
  };
}
function downsideB(game, pool) {
  const tools = [];
  const p = pool.slice();
  for (let i = 0; i < T.DOWNSIDE_B_TOOLS; i++) {
    const src = p.length ? p : pool;
    const k = rint(game.rng, src.length);
    tools.push(src[k]);
    if (p.length) p.splice(k, 1);
  }
  return {
    tool: tools[0], tools, road: 0, title: 'Double tools',
    give: tools.map((t) => plural(T.CARD_COUNT[t] || 1, LOWER[t])).join(' + '),
    downside: 'The next ' + T.DOWNSIDE_B_BUILDINGS + ' buildings appear at once', kind: 'B',
  };
}

export function openOffer(game) {
  const pool = poolFor(game.def, game.map.terrain);
  const options = [...pool, 'road'];
  const chosen = [];
  for (const f of game.forced) if (options.includes(f) && !chosen.includes(f) && chosen.length < T.OFFER_SIZE) chosen.push(f);
  const forcedCount = chosen.length;
  game.forced = [];
  while (chosen.length < Math.min(T.OFFER_SIZE, options.length)) {
    const rest = options.filter((o) => !chosen.includes(o));
    const wts = rest.map((o) => (o === game.def.mainTool ? T.MAIN_TOOL_WEIGHT : 1));
    const sum = wts.reduce((a, b) => a + b, 0);
    let x = rnd(game.rng) * sum, k = 0;
    while (k < rest.length - 1 && x >= wts[k]) { x -= wts[k]; k++; }
    chosen.push(rest[k]);
  }
  let cards = chosen.map((t) => makeCard(t, game.rng));
  // at most one downside card per offer; never replaces a card a trigger asked for
  if (rnd(game.rng) < T.DOWNSIDE_CHANCE && cards.length > forcedCount) {
    const slot = forcedCount + rint(game.rng, cards.length - forcedCount);
    cards[slot] = rnd(game.rng) < 0.5 ? downsideA() : downsideB(game, pool);
  }
  // keep the offer order random but fixed once made
  const order = shuffle(game.rng, cards.map((_, i) => i));
  cards = order.map((i) => cards[i]);
  game.offer = cards;
  game.offersGiven++;
  game.events.push({ type: 'offer' });
}

export function checkPick(game, index) {
  if (!game.offer) return { ok: false, reason: 'No cards to pick' };
  if (!Number.isInteger(index) || index < 0 || index >= game.offer.length) return { ok: false, reason: 'No such card' };
  return { ok: true };
}

export function applyPick(game, index) {
  const card = game.offer[index];
  game.inventory.road += card.road || 0;
  if (card.tools) for (const t of card.tools) game.inventory[t] = (game.inventory[t] || 0) + (T.CARD_COUNT[t] || 1);
  else if (card.tool !== 'road') game.inventory[card.tool] = (game.inventory[card.tool] || 0) + (card.n || 1);
  game.offer = null;
  if (card.kind === 'A') game.boostUntil = game.time.day + T.DOWNSIDE_A_DAYS - 1;
  if (card.kind === 'B') spawnAhead(game, T.DOWNSIDE_B_BUILDINGS);
}
