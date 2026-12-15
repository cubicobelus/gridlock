// Ways for copies of the game to talk. Each is { send(msg), onMessage(fn), close() }
// and delivers one sender's messages in order.

// Two tabs of the same browser (same site): for trying co-op on one computer.
export function tabsTransport(room = 'local') {
  const ch = new BroadcastChannel('gridlock-coop-' + room);
  let fn = null;
  ch.onmessage = (e) => { if (fn) fn(e.data); };
  return { send: (m) => ch.postMessage(m), onMessage: (f) => { fn = f; }, close: () => ch.close() };
}

// In memory, for tests: messages wait until flush(), so a test chooses when
// they arrive (latency). Every endpoint hears every other endpoint, like a room.
export function memoryRoom() {
  const ends = [], pending = [];
  function endpoint() {
    const e = { fn: null };
    e.api = {
      send: (m) => { for (const o of ends) if (o !== e) pending.push([o, JSON.parse(JSON.stringify(m))]); },
      onMessage: (f) => { e.fn = f; },
      close: () => { const i = ends.indexOf(e); if (i >= 0) ends.splice(i, 1); },
    };
    ends.push(e);
    return e.api;
  }
  function flush(n = Infinity) {
    let k = 0;
    while (pending.length && k++ < n) { const [o, m] = pending.shift(); if (o.fn) o.fn(m); }
  }
  return { endpoint, flush, get pending() { return pending.length; } };
}
