// Room-code link (net/peer.js): long messages are cut into pieces for the data
// channel and joined again on the other side, in order. The internet part
// (matchmaking server, WebRTC) is checked in the browser, not here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wire, newCode, cleanCode } from '../src/net/peer.js';

// two fake data channels joined back to back
function pair() {
  const a = { readyState: 'open', sent: 0 }, b = { readyState: 'open', sent: 0 };
  a.send = (s) => { a.sent++; b.onmessage({ data: s }); };
  b.send = (s) => { b.sent++; a.onmessage({ data: s }); };
  return [a, b];
}

test('short and long messages arrive whole and in order', () => {
  const [a, b] = pair(), got = [];
  const sendA = wire(a, () => {}); wire(b, (m) => got.push(m));
  const big = { t: 'start', state: 'x~'.repeat(90000) + '~3~', to: 'g' };
  sendA({ t: 'tick', to: 1 }); sendA(big); sendA({ t: 'tick', to: 2 }); sendA({ t: 'act', a: { type: 'road', note: '~2~' } });
  assert.deepEqual(got.map((m) => m.t), ['tick', 'start', 'tick', 'act']);
  assert.equal(got[1].state, big.state);
  assert.equal(got[3].a.note, '~2~');
  assert.ok(a.sent > 10, 'the snapshot went in pieces');
});

test('nothing is sent on a closed channel', () => {
  const [a] = pair(); a.readyState = 'closed';
  assert.equal(wire(a, () => {})({ t: 'x' }), false);
});

test('room codes avoid look-alike characters and typed codes are cleaned', () => {
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^[A-HJKMNP-Z2-9]{5}$/);
  assert.equal(cleanCode(' ab-3k9 '), 'AB3K9');
  assert.equal(cleanCode(null), '');
});
