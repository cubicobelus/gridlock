// Performance check: grows a town with the auto-player (no losing), and every
// few days times the sim step at that size. Also saves snapshots of the big
// towns so tools/bench.html can time drawing them in a browser.
//   npm run perf                                (plain and sprawl to day 160, plus the stress town)
//   node tools/perf.mjs --maps sprawl --days 220 --every 20
// The sim runs 50 steps per game second; at 4x speed that is 200 steps a
// second, so a step must stay well under 5 ms or the game falls behind.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMap, makePlayer, playTick } from './sim.mjs';
import { createGame, step, serialize } from '../src/sim/game.js';
import * as T from '../src/tuning.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const maps = opt('maps', 'plain,sprawl').split(',');
const days = Number(opt('days', 160));
const every = Number(opt('every', 20));
const strategy = opt('strategy', 'greedy');
const seed = Number(opt('seed', 1));
const outDir = path.join(HERE, '..', 'out');
fs.mkdirSync(outDir, { recursive: true });

const pct = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const now = () => Number(process.hrtime.bigint()) / 1e6;

console.log(`${os.cpus()[0].model.trim()}, node ${process.version}`);
const summary = { cpu: os.cpus()[0].model.trim(), node: process.version, at: new Date().toISOString(), runs: [] };
for (const id of maps) {
  const game = createGame(loadMap(id), seed, { noOver: true });
  const pl = makePlayer(strategy);
  playTick(game, pl);
  console.log(`\n${id} (${strategy}, seed ${seed})`);
  console.log('  day  houses works  links  cars | step ms: mean   p95   max | 4x speed uses');
  let nextAt = every;
  const rows = [];
  while (game.time.day <= days) {
    if (game.offer) playTick(game, pl);
    const timing = game.time.day >= nextAt;
    const t = timing ? now() : 0;
    step(game);
    if (timing) {
      (rows.cur || (rows.cur = [])).push(now() - t);
      if (rows.cur.length >= T.STEPS_PER_DAY / 2) {
        const xs = rows.cur; rows.cur = null;
        const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
        const r = {
          day: game.time.day, houses: game.houses.length, works: game.works.length, links: game.links.length, cars: game.cars.length,
          mean, p95: pct(xs, 0.95), max: Math.max(...xs),
        };
        rows.push(r);
        // share of a real second spent on the sim at 4x speed (200 steps a second)
        const load = mean * 4 * (1 / T.DT) / 1000;
        console.log(`  ${String(r.day).padStart(3)}  ${String(r.houses).padStart(6)} ${String(r.works).padStart(5)} ${String(r.links).padStart(6)} ${String(r.cars).padStart(5)} |      ${mean.toFixed(3).padStart(6)} ${r.p95.toFixed(3).padStart(5)} ${r.max.toFixed(2).padStart(5)} | ${(load * 100).toFixed(0)}% of a CPU core`);
        fs.writeFileSync(path.join(outDir, `perf-${id}-day${r.day}.json`), JSON.stringify({ mapId: id, state: serialize(game) }));
        nextAt += every;
      }
    }
    if (game.time.step % 20 === 0) playTick(game, pl);
  }
  summary.runs.push({ map: id, strategy, seed, rows });
}
// the full-map stress town (far bigger than a normal run) as a ceiling
if (argv.includes('--stress')) {
  const { buildStress } = await import('./sim.mjs');
  const { act } = await import('../src/sim/game.js');
  const { game } = buildStress(1, 600);
  const go = () => { if (game.offer) act(game, { type: 'pick', index: 0 }); step(game); };
  for (let i = 0; i < T.STEPS_PER_DAY * 3; i++) go();
  const xs = [];
  for (let i = 0; i < 400; i++) { const t = now(); go(); xs.push(now() - t); }
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  console.log(`
stress town: ${game.houses.length} houses, ${game.works.length} works, ${game.links.length} links, ${game.cars.length} cars | step ms ${mean.toFixed(3)} p95 ${pct(xs, 0.95).toFixed(3)} | ${(mean * 4 / T.DT / 10).toFixed(0)}% of a core at 4x`);
  fs.writeFileSync(path.join(outDir, 'perf-stress.json'), JSON.stringify({ mapId: 'stress', state: serialize(game) }));
}
// the bench times the two biggest towns of each map plus the stress town
const byMap = new Map();
for (const f of fs.readdirSync(outDir)) {
  const m = /^perf-(\w+)-day(\d+)\.json$/.exec(f);
  if (!m) continue;
  if (!byMap.has(m[1])) byMap.set(m[1], []);
  byMap.get(m[1]).push([+m[2], f]);
}
const snaps = [];
for (const list of byMap.values()) snaps.push(...list.sort((x, y) => y[0] - x[0]).slice(0, 2).map((x) => x[1]));
if (fs.existsSync(path.join(outDir, 'perf-stress.json'))) snaps.push('perf-stress.json');
fs.writeFileSync(path.join(outDir, 'perf-index.json'), JSON.stringify(snaps));
fs.writeFileSync(path.join(outDir, `perf-${Date.now()}.json`), JSON.stringify(summary, null, 1));
console.log('\nSnapshots saved in out/. Next: npm start, then open http://localhost:8123/tools/bench.html with the tab in front.');
