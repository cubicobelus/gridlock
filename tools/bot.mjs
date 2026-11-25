// Balance bot: plays every map with every strategy over many seeds and prints
// mean / min / max days lasted, plus how much days vary between seeds.
//   node tools/bot.mjs                    (all maps, all strategies, 20 seeds)
//   node tools/bot.mjs --maps plain,river --seeds 50 --days 80
// Writes a JSON summary to out/bot-<timestamp>.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRATEGIES, loadMap, runGame } from './sim.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const index = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'maps', 'index.json'), 'utf8'));
const maps = opt('maps', index.map((m) => m.id).join(',')).split(',');
const strategies = opt('strategies', STRATEGIES.join(',')).split(',');
const seeds = Number(opt('seeds', 20));
const days = Number(opt('days', 80));

const stat = (xs) => {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return { mean, sd, min: Math.min(...xs), max: Math.max(...xs) };
};

const rows = [];
let failedChecks = 0;
const t0 = Date.now();
for (const id of maps) {
  const map = loadMap(id);
  for (const s of strategies) {
    const d = [], sc = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const r = runGame({ map, seed, days, strategy: s });
      if (r.overlaps || r.nan || r.maxIdle > 120) {
        failedChecks++;
        console.log(`  check failed: ${id} ${s} seed ${seed} day ${r.days}: overlaps ${r.overlaps} nan ${r.nan} maxIdle ${r.maxIdle.toFixed(1)} s`);
      }
      d.push(r.days); sc.push(r.score);
    }
    const ds = stat(d), ss = stat(sc);
    rows.push({ map: id, strategy: s, days: ds, score: ss, under15: d.filter((x) => x < 25).length });
    console.log(`${id.padEnd(8)} ${s.padEnd(14)} days mean ${ds.mean.toFixed(1).padStart(5)}  sd ${ds.sd.toFixed(1).padStart(4)}  min ${String(ds.min).padStart(3)}  max ${String(ds.max).padStart(3)}  score ${ss.mean.toFixed(0).padStart(5)}  under 25 days: ${rows.at(-1).under15}/${seeds}`);
  }
}
// Per map: spread between strategies (skill) vs spread between seeds (luck).
console.log('');
for (const id of maps) {
  const r = rows.filter((x) => x.map === id);
  const means = r.map((x) => x.days.mean);
  const skill = Math.max(...means) - Math.min(...means);
  const luck = r.reduce((a, x) => a + x.days.sd, 0) / r.length;
  console.log(`${id.padEnd(8)} skill spread ${skill.toFixed(1)} days, luck spread (avg sd) ${luck.toFixed(1)} days`);
}
console.log(`\nchecks failed: ${failedChecks}, run time ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const outDir = path.join(HERE, '..', 'out');
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `bot-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(file, JSON.stringify({ seeds, days, rows }, null, 1));
console.log('wrote ' + path.relative(process.cwd(), file));
