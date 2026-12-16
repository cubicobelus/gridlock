// Two computers over the internet with a room code (P-27, Ethan 2026-12-15:
// "room codes would be chill"). The browsers find each other once through
// PeerJS's free public matchmaking server, which only passes connection details
// along; after that the game talks straight between the browsers on a WebRTC
// data channel. This speaks the server's small protocol itself (no library):
// a WebSocket that relays OFFER / ANSWER / CANDIDATE messages to a peer id,
// in the same message format as the PeerJS library (the server checks it).
//
// The host registers the id made from its room code; each guest registers a
// random id and sends the host an offer. The transports returned here have the
// shape session.js expects: { send(msg), onMessage(fn), close() }. Messages
// are JSON; long ones (a game snapshot, ~10-150 KB) go in 16 KB pieces, which
// an ordered data channel delivers in order.

const SERVER = 'wss://0.peerjs.com:443/peerjs';
const KEY = 'peerjs';
// Google's public STUN finds each side's address so the two browsers can link
// directly (home Wi-Fi is usually fine). There is no relay (TURN) server: PeerJS's
// old public ones no longer resolve (checked 2026-12-15), so a network that blocks
// direct links (some school or work Wi-Fi) cannot join. A relay would need an
// account with a TURN service.
export const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const PIECE = 16000;
// The server says EXPIRE for a code nobody hosts only some of the time
// (checked 2026-12-15: 3 of 6), so a wrong code can also end in this timeout.
const CONNECT_MS = 12000;

// Room codes: 5 letters and digits, none that look alike (no 0/O, 1/I/L).
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newCode = (n = 5) => Array.from({ length: n }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const hostId = (code) => 'gridlock-room-' + code.toLowerCase();
const rand = () => Math.random().toString(36).slice(2, 10);

// The matchmaking socket. Calls on(type, msg) for OPEN, ID-TAKEN, ERROR,
// OFFER, ANSWER, CANDIDATE, EXPIRE and LEAVE, and on('CLOSED') when it drops.
// The same id and token reconnect to a dropped registration.
function signal(id, token, on, opts = {}) {
  const ws = new (opts.WebSocket || WebSocket)(`${opts.server || SERVER}?key=${KEY}&id=${encodeURIComponent(id)}&token=${token}&version=1.5.4`);
  let beat = 0, closed = false;
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.type === 'OPEN') beat = setInterval(() => { if (ws.readyState === 1) ws.send('{"type":"HEARTBEAT"}'); }, 5000);
    on(m.type, m);
  };
  const end = () => { if (closed) return; closed = true; clearInterval(beat); on('CLOSED', {}); };
  ws.onclose = end;
  ws.onerror = end;
  return {
    send(type, dst, payload) { if (ws.readyState === 1) ws.send(JSON.stringify({ type, dst, payload })); },
    close() { closed = true; clearInterval(beat); try { ws.close(); } catch (err) { /* already closed */ } },
  };
}

// One data channel, with long messages cut into pieces and joined again.
export function wire(dc, deliver) {
  let parts = null;
  dc.onmessage = (e) => {
    const s = String(e.data);
    let text = s;
    if (parts) { parts.got.push(s); if (parts.got.length < parts.n) return; text = parts.got.join(''); parts = null; }
    else if (s.charCodeAt(0) === 0x7e) {        // "~n~" starts a message of n pieces (JSON never starts with ~)
      parts = { n: +s.slice(1, s.indexOf('~', 1)), got: [] };
      return;
    }
    let m; try { m = JSON.parse(text); } catch (err) { return; }
    deliver(m);
  };
  return (m) => {
    if (dc.readyState !== 'open') return false;
    const s = JSON.stringify(m);
    if (s.length <= PIECE) { dc.send(s); return true; }
    const n = Math.ceil(s.length / PIECE);
    dc.send('~' + n + '~');
    for (let i = 0; i < n; i++) dc.send(s.slice(i * PIECE, (i + 1) * PIECE));
    return true;
  };
}

// Host a room. status(kind, info): 'open' (registered; info.code), 'taken'
// (code in use: host again with another), 'join' (info.by), 'leave' (info.by),
// 'error' (info.reason), 'lost' (matchmaking dropped and did not come back:
// nobody new can join; players already in stay). A drop retries a few times.
export function hostRoom(code, status, opts = {}) {
  let fn = null, sig = null, dead = false, retries = 0, retryAt = 0;
  const token = rand();
  const conns = new Map();                      // connection id -> { pc, send, by, open, wait: [] }
  const drop = (cid) => {
    const c = conns.get(cid); if (!c) return;
    conns.delete(cid); try { c.pc.close(); } catch (err) { /* closed */ }
    if (c.open) status('leave', { by: c.by });
  };
  async function offer(src, p) {
    const pc = new RTCPeerConnection({ iceServers: opts.ice || ICE, iceTransportPolicy: opts.relayOnly ? 'relay' : 'all' });
    const c = { pc, send: null, by: null, open: false, wait: [] };
    conns.set(p.cid, c);
    pc.onicecandidate = (e) => { if (e.candidate) sig.send('CANDIDATE', src, { type: 'data', connectionId: p.cid, candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') drop(p.cid); };
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      c.send = wire(dc, (m) => {
        if (!c.by && m && m.by) { c.by = m.by; c.open = true; status('join', { by: c.by }); }
        if (fn) fn(m);
      });
      dc.onclose = () => drop(p.cid);
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: p.sdp });
      for (const cand of c.wait) await pc.addIceCandidate(cand).catch(() => {});
      c.wait = null;
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      sig.send('ANSWER', src, { type: 'data', connectionId: p.cid, sdp: { type: 'answer', sdp: ans.sdp }, browser: 'chrome' });
    } catch (err) { drop(p.cid); }
  }
  const onSignal = (type, m) => {
    if (dead) return;
    const p = m.payload || {};
    if (type === 'OPEN') { retries = 0; status('open', { code }); }
    else if (type === 'ID-TAKEN') { dead = true; sig.close(); status('taken', {}); }
    else if (type === 'ERROR') status('error', { reason: (p && p.msg) || 'Matchmaking error' });
    else if (type === 'OFFER' && p.connectionId && p.sdp) offer(m.src, { cid: p.connectionId, sdp: p.sdp.sdp });
    else if (type === 'CANDIDATE' && p.connectionId) {
      const c = conns.get(p.connectionId); if (!c) return;
      if (c.wait) c.wait.push(p.candidate); else c.pc.addIceCandidate(p.candidate).catch(() => {});
    } else if (type === 'CLOSED') {
      if (retries >= 5) { status('lost', {}); return; }
      retries++;
      retryAt = setTimeout(() => { if (!dead) sig = signal(hostId(code), token, onSignal, opts); }, 1500 * retries);
    }
  };
  sig = signal(hostId(code), token, onSignal, opts);
  return {
    code,
    send(m) { for (const c of conns.values()) if (c.send) c.send(m); },
    onMessage(f) { fn = f; },
    close() { dead = true; clearTimeout(retryAt); sig.close(); for (const cid of [...conns.keys()]) { const c = conns.get(cid); conns.delete(cid); try { c.pc.close(); } catch (err) { /* closed */ } } },
    get players() { return [...conns.values()].filter(c => c.open).length; },
  };
}

// Join a room by its code. status(kind, info): 'connecting', 'open' (talking to
// the host), 'nohost' (no room with that code), 'failed' (could not connect),
// 'closed' (the host left or the link dropped).
export function joinRoom(code, status, opts = {}) {
  let fn = null, sig = null, pc = null, send = null, done = false, opened = false;
  const cid = 'dc_' + rand(), queue = [];
  let wait = [];
  const finish = (kind) => {
    if (done) return; done = true;
    clearTimeout(timer); if (sig) sig.close(); try { if (pc) pc.close(); } catch (err) { /* closed */ }
    status(kind, {});
  };
  const timer = setTimeout(() => { if (!opened) finish('failed'); }, opts.timeout || CONNECT_MS);
  status('connecting', {});
  sig = signal('gridlock-guest-' + rand(), rand(), async (type, m) => {
    if (done) return;
    const p = m.payload || {};
    if (type === 'OPEN') {
      pc = new RTCPeerConnection({ iceServers: opts.ice || ICE, iceTransportPolicy: opts.relayOnly ? 'relay' : 'all' });
      const dc = pc.createDataChannel('gridlock', { ordered: true });
      send = wire(dc, (msg) => { if (fn) fn(msg); });
      dc.onopen = () => { opened = true; clearTimeout(timer); sig.close(); for (const q of queue.splice(0)) send(q); status('open', {}); };
      dc.onclose = () => { if (opened) finish('closed'); };
      pc.onicecandidate = (e) => { if (e.candidate) sig.send('CANDIDATE', hostId(code), { type: 'data', connectionId: cid, candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') finish(opened ? 'closed' : 'failed'); };
      const o = await pc.createOffer();
      await pc.setLocalDescription(o);
      sig.send('OFFER', hostId(code), { type: 'data', connectionId: cid, label: cid, serialization: 'json', reliable: true, sdp: { type: 'offer', sdp: o.sdp }, browser: 'chrome' });
    } else if (type === 'ANSWER' && p.connectionId === cid) {
      await pc.setRemoteDescription({ type: 'answer', sdp: p.sdp.sdp });
      for (const cand of wait) await pc.addIceCandidate(cand).catch(() => {});
      wait = null;
    } else if (type === 'CANDIDATE' && p.connectionId === cid) {
      if (wait) wait.push(p.candidate); else pc.addIceCandidate(p.candidate).catch(() => {});
    } else if (type === 'EXPIRE' || type === 'ID-TAKEN' || type === 'ERROR') {
      if (!opened) finish(type === 'EXPIRE' ? 'nohost' : 'failed');
    } else if (type === 'CLOSED') {
      if (!opened) finish('failed');
    }
  }, opts);
  return {
    send(m) { if (opened && send) send(m); else queue.push(m); },
    onMessage(f) { fn = f; },
    close() { finish('left'); },
  };
}
