import * as T from '../tuning.js';

// Seconds between a workplace's asks today: one rule for every workplace
// (Ethan 2026-12-15), a little sooner each day, sooner still once upgraded.
// A map may scale the whole curve (askScale) when its towns are far apart.
export function askEvery(game, w) {
  const base = Math.max(T.ASK_EVERY_MIN_S, T.ASK_EVERY_S - T.ASK_FASTER_PER_DAY * (game.time.day - 1));
  return base * ((game.def && game.def.askScale) || 1) * (w.tier === 2 ? T.ASK_UPGRADED : 1);
}
