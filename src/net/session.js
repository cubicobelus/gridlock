// Co-op lockstep (P-27). One host decides the order of every player action;
// every copy of the game applies the same actions between the same sim steps,
// so all copies stay identical (the sim is deterministic and only act() and
// step() change a game). Only actions and step counts travel, plus one
// snapshot of the game when a guest joins or the host starts a new run.
//
// Host -> guests, one ordered stream:
//   start {mapId, state, speed, to?}  load this game (new run; with `to`, only that
//                                 guest: a join or a resync)
//   act   {at, by, action}        apply this action now; the copy is at step `at`
//   tick  {to}                    run the sim up to step `to`
//   hash  {at, h}                 the host's game hash at step `at`, to catch drift
//   speed {n}                     the host's game speed (0 = paused)
//   nack  {to, reason}            your request was refused (for a tip)
//   cursor {by, x, y}             where a player is pointing (world pixels)
// Guest -> host:
//   hello {by}  req {by, action}  speed {by, n}  cursor {by, x, y}
//
// Every message carries `by`, the sender's id. The transport must deliver each
// sender's messages in order (BroadcastChannel and ordered WebRTC data
// channels do). A guest never runs past the last `tick` it was sent, and the
// host sends an action only between its own steps, so a guest always reaches
// an action's step exactly when the action arrives in the stream.

const HASH_EVERY = 200; // steps (10 s of game time at 1x)

// FNV-1a over the saved game, without the per-copy event queue
export function hashGame(game) {
  const s = JSON.stringify(game, (k, v) => (k === 'events' ? undefined : v));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

const newId = () => Math.random().toString(36).slice(2, 8);

// The host runs the real game: its own actions apply at once, guests' requests
// apply when they arrive, and each applied action is sent to every guest.
// hooks: applied(action, by)  speed(n)  cursor(by, x, y)  peer(by)
export function createHost({ sim, transport, getGame, getMapId, getSpeed, hooks = {} }) {
  const id = 'host';
  let lastTick = -1, lastHash = -Infinity;
  const peers = new Set();
  const send = (m) => transport.send({ ...m, by: id });
  const game = () => getGame();
  // the whole game: to one guest that joined or drifted, or to everyone for a new run
  function start(to) {
    const g = game(); if (!g) return;
    send({ t: 'start', to: to || undefined, mapId: getMapId(), state: sim.serialize(g), speed: getSpeed() });
    lastTick = g.time.step; lastHash = g.time.step;
  }
  function apply(action, by) {
    const g = game(); if (!g) return { ok: false, reason: 'No game' };
    const at = g.time.step, r = sim.act(g, action);
    if (r.ok) { send({ t: 'act', at, action, from: by }); if (by !== id && hooks.applied) hooks.applied(action, by); }
    return r;
  }
  transport.onMessage((m) => {
    if (!m || m.by === id) return;
    if (m.t === 'hello') { const isNew = !peers.has(m.by); peers.add(m.by); if (isNew && hooks.peer) hooks.peer(m.by); start(m.by); }
    else if (m.t === 'req') { const r = apply(m.action, m.by); if (!r.ok) send({ t: 'nack', to: m.by, reason: r.reason }); }
    else if (m.t === 'speed') { if (hooks.speed) hooks.speed(m.n); }
    else if (m.t === 'cursor') { if (hooks.cursor) hooks.cursor(m.by, m.x, m.y); send({ t: 'cursor', from: m.by, x: m.x, y: m.y }); }
  });
  return {
    role: 'host', id, peers,
    act: (action) => apply(action, id),
    // call once a frame, after stepping the game
    afterSteps() {
      const g = game(); if (!g || !peers.size) return;
      const s = g.time.step;
      if (s !== lastTick) { send({ t: 'tick', to: s }); lastTick = s; }
      if (s - lastHash >= HASH_EVERY) { send({ t: 'hash', at: s, h: hashGame(g) }); lastHash = s; }
    },
    start: () => start(),        // a new run (or anything that replaced the game): send it whole
    leave: (by) => { peers.delete(by); },
    speed: (n) => send({ t: 'speed', n }),
    cursor: (x, y) => send({ t: 'cursor', from: id, x, y }),
  };
}

// A guest copies the host's game. Its own actions go to the host and apply
// when the host sends them back in the stream, so they show after a round trip.
// hooks: start(game, mapId, speed)  applied(action, by)  speed(n)  nack(reason)  cursor(by, x, y)  desync()
export function createGuest({ sim, transport, hooks = {} }) {
  const id = newId();
  const queue = [];
  let game = null, frontier = 0, drift = false;
  const send = (m) => transport.send({ ...m, by: id });
  transport.onMessage((m) => {
    if (!m || m.by === id) return;
    if (m.t === 'nack') { if (m.to === id && hooks.nack) hooks.nack(m.reason); return; }
    if (m.t === 'cursor') { if (m.by === 'host' && m.from !== id && hooks.cursor) hooks.cursor(m.from, m.x, m.y); return; }
    if (m.by !== 'host') return;                       // other guests' requests are for the host
    if (m.t === 'start' && m.to && m.to !== id) return; // another guest's join
    if (m.t === 'start') queue.length = 0;              // a snapshot replaces everything before it
    if (m.t === 'tick') frontier = Math.max(frontier, m.to);
    queue.push(m);
  });
  function resync() { drift = true; queue.length = 0; game = null; send({ t: 'hello' }); if (hooks.desync) hooks.desync(); }
  // Work through the stream, running at most `budget` sim steps. Returns steps run.
  function pump(budget) {
    let ran = 0;
    while (queue.length) {
      const m = queue[0];
      if (m.t === 'start') {
        game = sim.load(m.state); frontier = game.time.step; drift = false;
        if (hooks.start) hooks.start(game, m.mapId, m.speed);
      } else if (!game) { /* waiting for a snapshot */ }
      else if (m.t === 'act') {
        if (game.time.step !== m.at) { resync(); return ran; }
        const r = sim.act(game, m.action);
        if (!r.ok) { resync(); return ran; }
        if (hooks.applied) hooks.applied(m.action, m.from);
      } else if (m.t === 'tick') {
        while (game.time.step < m.to && ran < budget) { sim.step(game); ran++; }
        if (game.time.step < m.to) return ran;           // out of budget: carry on next frame
      } else if (m.t === 'hash') {
        if (game.time.step === m.at && hashGame(game) !== m.h) { resync(); return ran; }
      } else if (m.t === 'speed') { if (hooks.speed) hooks.speed(m.n); }
      queue.shift();
    }
    return ran;
  }
  return {
    role: 'guest', id,
    join: () => send({ t: 'hello' }),
    act(action) { send({ t: 'req', action }); return { ok: true, pending: true }; },
    pump,
    behind: () => (game ? frontier - game.time.step : 0),  // steps the host is ahead of this copy
    get game() { return game; },
    get drifted() { return drift; },
    speed: (n) => send({ t: 'speed', n }),
    cursor: (x, y) => send({ t: 'cursor', x, y }),
  };
}
