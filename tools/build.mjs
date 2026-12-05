// Builds index.html: the whole game in one file that opens by double-click,
// like the other games. No dependencies.
//   node tools/build.mjs          -> writes index.html
//   node tools/build.mjs --check  -> exits 1 if index.html is out of date
//
// The source stays as ES modules (the sim also runs in Node for the tests and
// the bot). Here each module becomes a function scope, in dependency order; its
// imports become reads from the modules before it. The stylesheet and the maps
// are inlined, so nothing is fetched (browsers block that on file://).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const IMPORT = /^\s*import\s+(?:\*\s+as\s+(\w+)|\{([^}]*)\})\s+from\s+['"]([^'"]+)['"];?[^\n]*$/gm;
const EXPORT = /^export\s+(?:async\s+)?(function\*?|const|let|class)\s+(\w+)/gm;

// --- modules, depth first so each comes after what it imports ---
const order = [], seen = new Map();
function visit(file, stack = []) {
  if (seen.get(file) === 'done') return;
  if (seen.get(file) === 'busy') throw new Error('Import cycle: ' + [...stack, file].map(rel).join(' -> '));
  seen.set(file, 'busy');
  const src = read(file);
  if (/\bimport\s*\(/.test(src)) throw new Error(rel(file) + ': dynamic import() is not supported by the build');
  for (const m of src.matchAll(IMPORT)) visit(path.resolve(path.dirname(file), m[3]), [...stack, file]);
  seen.set(file, 'done');
  order.push(file);
}
const entry = path.join(ROOT, 'src', 'main.js');
visit(entry);

const ids = new Map(order.map((f, i) => [f, '$m' + i]));
const parts = order.map((file) => {
  let src = read(file);
  const names = [];
  src = src.replace(IMPORT, (all, star, list, spec) => {
    const id = ids.get(path.resolve(path.dirname(file), spec));
    if (star) return `const ${star} = ${id};`;
    const binds = list.split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => { const [a, b] = s.split(/\s+as\s+/); return b ? `${a.trim()}: ${b.trim()}` : a.trim(); });
    return `const { ${binds.join(', ')} } = ${id};`;
  });
  src = src.replace(EXPORT, (all, kind, name) => { names.push(name); return all.replace(/^export\s+/, ''); });
  if (/^\s*export\b/m.test(src)) throw new Error(rel(file) + ': an export form the build does not handle');
  const isEntry = file === entry;
  const body = src.trimEnd().split('\n').map((l) => (l ? '  ' + l : l)).join('\n');
  // the entry may use top-level await; nothing imports it
  return isEntry
    ? `// ---- ${rel(file)} ----\n(async () => {\n${body}\n})().catch((e) => { console.error(e); });`
    : `// ---- ${rel(file)} ----\nconst ${ids.get(file)} = (() => {\n${body}\n  return { ${names.join(', ')} };\n})();`;
});

// --- maps ---
const mapsDir = path.join(ROOT, 'maps');
const idx = JSON.parse(read(path.join(mapsDir, 'index.json')));
const maps = { index: idx };
for (const e of Array.isArray(idx) ? idx : idx.maps || []) {
  const id = typeof e === 'string' ? e : e.id;
  maps[id] = JSON.parse(read(path.join(mapsDir, id + '.json')));
}

// --- page ---
const css = read(path.join(ROOT, 'src', 'ui', 'style.css'));
const js = parts.join('\n\n');
const safe = (s) => s.replace(/<\/(script|style)/gi, '<\\/$1');
let html = read(path.join(ROOT, 'dev.html'));
const CSS_TAG = /<link rel="stylesheet" href="src\/ui\/style\.css">/, JS_TAG = /<script type="module" src="src\/main\.js"><\/script>[\s\S]*?(?=<\/body>)/;
if (!CSS_TAG.test(html) || !JS_TAG.test(html)) throw new Error('dev.html changed shape; update tools/build.mjs');
html = html.replace('<title>Gridlock (dev)</title>', '<title>Gridlock</title>');
const DESC = /(<meta name="description" content="([^"]*)">)/;
if (!DESC.test(html)) throw new Error('dev.html has no description meta; update tools/build.mjs');
const SITE = 'https://cubicobelus.github.io/gridlock/';
html = html.replace(DESC, (all, tag, desc) => [tag,
  '<meta property="og:type" content="website">',
  '<meta property="og:title" content="Gridlock">',
  `<meta property="og:description" content="${desc}">`,
  `<meta property="og:url" content="${SITE}">`,
  `<meta property="og:image" content="${SITE}preview.jpg">`,
  '<meta property="og:image:width" content="1200">',
  '<meta property="og:image:height" content="630">',
  '<meta property="og:image:alt" content="Gridlock: a small town&#39;s road network with commuters on the way to work.">',
  '<meta name="twitter:card" content="summary_large_image">'].join('\n'));
html = html.replace(CSS_TAG, () => `<style>\n${safe(css)}\n</style>`);
html = html.replace(JS_TAG, () =>
  `<script>\n// Built by tools/build.mjs from src/ and maps/. Edit those, then rebuild.\n` +
  `"use strict";\nglobalThis.COMMUTE_MAPS = ${JSON.stringify(maps)};\n\n${safe(js)}\n</script>\n`);
const favicon = read(path.join(ROOT, 'favicon.svg')).trim().replace(/\s*\n\s*/g, '').replace(/"/g, "'").replace(/</g, '%3C').replace(/>/g, '%3E').replace(/#/g, '%23');
html = html.replace('<link rel="icon" type="image/svg+xml" href="favicon.svg">', () => `<link rel="icon" href="data:image/svg+xml,${favicon}">`);
// phone notice: shown on touch-first devices (no phone layout yet), nothing stored
html = html.replace(/<\/body>/, () => read(path.join(ROOT, 'tools', 'phone-notice.html')) + '</body>');
html = html.replace('<!doctype html>', '<!doctype html>\n<!-- Gridlock: the whole game in one file. Built by tools/build.mjs; do not edit by hand. -->');

const out = path.join(ROOT, 'index.html');
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(out) ? read(out) : '';
  if (cur !== html) { console.error('index.html is out of date: run node tools/build.mjs'); process.exit(1); }
  console.log('index.html is up to date');
} else {
  fs.writeFileSync(out, html);
  console.log(`wrote index.html (${(html.length / 1024).toFixed(0)} KB, ${order.length} modules, ${Object.keys(maps).length - 1} maps)`);
}
