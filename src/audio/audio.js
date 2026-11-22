// Web Audio synth, no files (notes/art.md, Sound). One master volume.
const NOTE = { amber: 523.25, cyan: 587.33, pink: 659.25, lime: 783.99, violet: 880 }; // C major pentatonic

export function createAudio() {
  let ctx = null, master = null, humGain = null, humFilter = null, volume = 0.7, hidden = false, chimes = [], overFade = false;

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    try {
      ctx = new AC(); master = ctx.createGain(); master.gain.value = volume * volume * 0.8; master.connect(ctx.destination);
      // city hum: looped low-passed noise
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0); let last = 0;
      for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.04 * w) / 1.04; d[i] = last * 8; }
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      humFilter = ctx.createBiquadFilter(); humFilter.type = 'lowpass'; humFilter.frequency.value = 160;
      humGain = ctx.createGain(); humGain.gain.value = 0;
      src.connect(humFilter); humFilter.connect(humGain); humGain.connect(master); src.start();
    } catch (e) { ctx = null; return null; }
    return ctx;
  }
  const ok = () => ctx && ctx.state !== 'closed' && !hidden;

  function tone(freq, t0, dur, { type = 'sine', vol = 0.2, attack = 0.01, to = null, dest = null } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t0); if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + attack); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(dest || master); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function noiseBurst(t0, dur, freq, vol, reverse = false) {
    const n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) { const k = reverse ? i / n : 1 - i / n; d[i] = (Math.random() * 2 - 1) * k * k; }
    const s = ctx.createBufferSource(); s.buffer = buf; const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.2;
    const g = ctx.createGain(); g.gain.value = vol; s.connect(f); f.connect(g); g.connect(master); s.start(t0);
  }

  return {
    unlock() { ensure(); if (ctx && ctx.state === 'suspended' && !hidden) ctx.resume(); },
    setVolume(v) { volume = Math.min(1, Math.max(0, v)); if (master) master.gain.setTargetAtTime(volume * volume * 0.8, ctx.currentTime, 0.03); },
    setHidden(h) { hidden = h; if (!ctx) return; if (h) ctx.suspend(); else ctx.resume(); },
    // cars: number on the road; running: hum on only while a run is live
    hum(cars, running) {
      if (!ctx || !humGain) return;
      const target = running && !overFade ? Math.min(0.1, 0.012 + cars * 0.0016) : 0;
      humGain.gain.setTargetAtTime(target, ctx.currentTime, 0.4);
      humFilter.frequency.setTargetAtTime(150 + Math.min(cars, 60) * 4, ctx.currentTime, 0.4);
    },
    resetRun() { overFade = false; },
    arrive(colour) {
      if (!ok()) return; const now = ctx.currentTime;
      chimes = chimes.filter(t => now - t < 1); if (chimes.length >= 4) return;
      const vol = 0.14 / (1 + chimes.length * 0.7); chimes.push(now);
      const f = NOTE[colour] || 660;
      tone(f, now, 0.9, { vol, attack: 0.004 }); tone(f * 2.01, now, 0.4, { vol: vol * 0.25, attack: 0.004 });
    },
    warn(level = 1) {
      if (!ok()) return; const t = ctx.currentTime, v = level > 1 ? 0.2 : 0.15;
      tone(196, t, 0.28, { vol: v, type: 'triangle' }); tone(165, t + 0.2, 0.34, { vol: v, type: 'triangle' });
    },
    spawn(bright) {
      if (!ok()) return; const t = ctx.currentTime;
      const notes = bright ? [392, 587.33, 783.99] : [293.66, 392];
      notes.forEach((f, i) => tone(f, t + i * 0.09, bright ? 1.2 : 0.9, { vol: bright ? 0.07 : 0.05, attack: 0.25 }));
    },
    tick(i = 0) { if (!ok()) return; const t = ctx.currentTime; tone(520 + (i % 5) * 18, t, 0.05, { vol: 0.07, type: 'triangle', attack: 0.002 }); },
    untick() { if (!ok()) return; const t = ctx.currentTime; tone(380, t, 0.06, { vol: 0.06, type: 'triangle', attack: 0.002, to: 520 }); },
    thunk() { if (!ok()) return; const t = ctx.currentTime; tone(130, t, 0.16, { vol: 0.25, to: 70, attack: 0.003 }); noiseBurst(t, 0.06, 500, 0.05); },
    card() { if (!ok()) return; const t = ctx.currentTime; [261.63, 329.63, 392, 493.88].forEach((f, i) => tone(f, t + i * 0.04, 1.4, { vol: 0.07, type: 'triangle', attack: 0.03 })); },
    over() {
      if (!ctx) return; overFade = true; if (humGain) humGain.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
      if (!ok()) return; const t = ctx.currentTime;
      [[440, 0], [349.23, 0.5], [293.66, 1.0], [220, 1.5]].forEach(([f, d]) => tone(f, t + d, 2.4, { vol: 0.08, type: 'triangle', attack: 0.15 }));
    },
    click() { if (!ok()) return; tone(900, ctx.currentTime, 0.03, { vol: 0.025, attack: 0.002 }); },
  };
}
