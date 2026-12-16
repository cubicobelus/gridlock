// Co-op lockstep: a host and guests, each with its own copy of the game,
// stay identical while both sides build, with messages arriving late.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sim from '../src/sim/game.js';
import { doorTile } from '../src/sim/world.js';
import { createHost, createGuest, hashGame } from '../src/net/session.js';
import { memoryRoom } from '../src/net/transport.js';
import { loadMap } from './_util.mjs';

// small seeded random, so a failure can be replayed
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// a player who joins random houses to workplaces of their colour, a few links at a time
function player(rand) {
  const todo = [];
  return (game, act) => {
    if (game.offer) { act({ type: 'pick', index: Math.floor(rand() * 3) }); return; }
    if (!todo.length && game.houses.length && game.works.length) {
      const h = game.houses[Math.floor(rand() * game.houses.length)];
      const ws = game.works.filter((w) => w.colour === h.colour);
      if (!ws.length) return;
      const w = ws[Math.floor(rand() * ws.length)];
      let [x, y] = doorTile(h); const [tx, ty] = doorTile(w);
      while (x !== tx || y !== ty) {
        const nx = x !== tx ? x + Math.sign(tx - x) : x, ny = x !== tx ? y : y + Math.sign(ty - y);
        todo.push([[x, y], [nx, ny]]); x = nx; y = ny;
      }
    }
    for (let k = 0; k < 3 && todo.length; k++) { const [a, b] = todo.shift(); act({ type: 'road', from: a, to: b }); }
  };
}

function setup(seed, { guests = 1 } = {}) {
  const room = memoryRoom();
  const state = { game: sim.createGame(loadMap('plain'), seed, { noOver: true }), speed: 1 };
  const host = createHost({ sim, transport: room.endpoint(), getGame: () => state.game, getMapId: () => 'plain', getSpeed: () => state.speed });
  const gs = Array.from({ length: guests }, () => createGuest({ sim, transport: room.endpoint() }));
  for (const g of gs) g.join();
  return { room, state, host, gs };
}

// everything delivered and every guest caught up: all copies must match the host's
function settle({ room, state, gs }) {
  for (let i = 0; i < 50; i++) { room.flush(); for (const g of gs) g.pump(1e6); if (!room.pending) break; }
  for (const g of gs) {
    assert.ok(g.game, 'guest has a game');
    assert.equal(g.game.time.step, state.game.time.step, 'guest reached the host step');
    assert.equal(hashGame(g.game), hashGame(state.game), 'guest copy matches the host');
  }
}

test('host and guests stay identical while both build, with messages arriving late', () => {
  const ctx = setup(7, { guests: 2 });
  const { room, state, host, gs } = ctx;
  const rand = rng(99);
  const hostPlays = player(rng(1)), guestPlays = gs.map((_, i) => player(rng(2 + i)));
  room.flush(); for (const g of gs) g.pump(1e6);           // join: hello -> start
  let resyncs = 0;
  for (let frame = 0; frame < 1600; frame++) {
    // the host steps a few times a frame (never through a card offer), then reports
    const g = state.game;
    for (let s = 0; s < 2 && !g.offer; s++) sim.step(g);
    host.afterSteps();
    if (frame % 9 === 0) hostPlays(g, (a) => host.act(a));
    gs.forEach((guest, i) => { if (guest.game && frame % 7 === i) guestPlays[i](guest.game, (a) => guest.act(a)); });
    room.flush(Math.floor(rand() * 6));                     // some messages arrive now, the rest later
    for (const guest of gs) { guest.pump(1 + Math.floor(rand() * 4)); if (guest.drifted) resyncs++; }
  }
  settle(ctx);
  assert.equal(resyncs, 0, 'no copy drifted');
  assert.ok(state.game.links.length > 20, 'both sides built roads: ' + state.game.links.length);
  assert.ok(state.game.trips > 0, 'cars made trips');
});

test('a guest that joins mid-run gets the game as it is and keeps up', () => {
  const room = memoryRoom();
  const state = { game: sim.createGame(loadMap('plain'), 3, { noOver: true }), speed: 1 };
  const host = createHost({ sim, transport: room.endpoint(), getGame: () => state.game, getMapId: () => 'plain', getSpeed: () => 1 });
  const hostPlays = player(rng(5));
  for (let f = 0; f < 300; f++) { if (!state.game.offer) sim.step(state.game); host.afterSteps(); if (f % 5 === 0) hostPlays(state.game, (a) => host.act(a)); }
  const guest = createGuest({ sim, transport: room.endpoint() });
  guest.join(); room.flush(); guest.pump(1e6);
  assert.equal(guest.game.time.step, state.game.time.step);
  for (let f = 0; f < 300; f++) { if (!state.game.offer) sim.step(state.game); host.afterSteps(); if (f % 5 === 0) hostPlays(state.game, (a) => host.act(a)); room.flush(); guest.pump(3); }
  settle({ room, state, gs: [guest] });
});

test('a copy that drifts is caught by the hash check and reloads from the host', () => {
  const ctx = setup(11);
  const { room, state, host, gs: [guest] } = ctx;
  room.flush(); guest.pump(1e6);
  let desyncs = 0;
  const g = state.game, plays = player(rng(4));
  for (let f = 0; f < 60; f++) { if (!g.offer) sim.step(g); host.afterSteps(); plays(g, (a) => host.act(a)); room.flush(); guest.pump(1e6); }
  assert.ok(g.started && g.time.step > 0, 'the run started');
  guest.game.score += 1;                                    // something changed only this copy
  for (let f = 0; f < 400; f++) { if (g.offer) host.act({ type: 'pick', index: 0 }); sim.step(g); host.afterSteps(); room.flush(); guest.pump(1e6); if (guest.drifted) desyncs++; }
  assert.ok(desyncs > 0, 'drift noticed');
  settle(ctx);
});

test('a refused request comes back as a tip; a guest action shows only once the host applied it', () => {
  const ctx = setup(5);
  const { room, state, gs: [guest] } = ctx;
  const tips = [];
  // re-create the guest with a nack hook
  const g2 = createGuest({ sim, transport: room.endpoint(), hooks: { nack: (r) => tips.push(r) } });
  g2.join(); room.flush(); guest.pump(1e6); g2.pump(1e6);
  const [x, y] = doorTile(state.game.houses[0]);
  const r = g2.act({ type: 'road', from: [x, y], to: [x + 1, y] });
  assert.ok(r.pending, 'a guest action waits for the host');
  assert.equal(state.game.links.length, g2.game.links.length, 'nothing changed yet');
  room.flush(); g2.pump(1e6);
  assert.equal(g2.game.links.length, state.game.links.length);
  g2.act({ type: 'road', from: [-5, -5], to: [-4, -5] });   // off the map: refused
  room.flush();
  assert.equal(tips.length, 1);
  settle({ room, state, gs: [guest, g2] });
});

test('a guest joining mid-run does not reload the guests already playing', () => {
  const ctx = setup(11, { guests: 1 });
  const { room, state, host, gs } = ctx;
  settle(ctx);
  const first = gs[0].game;
  for (let i = 0; i < 40; i++) { sim.step(state.game); host.afterSteps(); }
  const late = createGuest({ sim, transport: room.endpoint() });
  late.join(); ctx.gs.push(late);
  settle(ctx);
  assert.equal(gs[0].game, first, 'the first guest kept its own copy (no snapshot sent to it)');
  assert.equal(host.peers.size, 2);
  host.leave([...host.peers][0]);
  assert.equal(host.peers.size, 1, 'a guest that left is forgotten');
});
