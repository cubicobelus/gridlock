import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGame, step, act } from '../src/sim/game.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export function loadMap(id) {
  return JSON.parse(fs.readFileSync(path.join(HERE, '..', 'maps', id + '.json'), 'utf8'));
}

// an all-land map for building small scenes by hand
export function blankMap(w = 30, h = 20, over = {}) {
  return {
    id: 'blank', name: 'Blank', blurb: '', size: [w, h],
    terrain: Array.from({ length: h }, () => '.'.repeat(w)),
    start: { house: { x: 2, y: 2, door: [1, 0] }, work: { x: 9, y: 2, door: [-1, 0] } },
    mainTool: 'light', startRoad: 500, zones: [{ name: 'all', open: 1, rects: [[1, 1, w - 2, h - 2]] }], triggers: [],
    ...over,
  };
}

export function road(game, pts) {
  for (let i = 1; i < pts.length; i++) {
    const r = act(game, { type: 'road', from: pts[i - 1], to: pts[i] });
    if (!r.ok && r.reason !== 'Already a road') throw new Error('road failed: ' + r.reason + ' ' + pts[i - 1] + '->' + pts[i]);
  }
}
export function line(game, a, b) {
  const pts = [a.slice()];
  let [x, y] = a;
  while (x !== b[0] || y !== b[1]) { x += Math.sign(b[0] - x); y += Math.sign(b[1] - y); pts.push([x, y]); }
  road(game, pts);
}

export function run(game, steps, each) {
  for (let i = 0; i < steps; i++) {
    if (game.offer) act(game, { type: 'pick', index: 0 });
    step(game);
    if (each) each(game, i);
  }
}
