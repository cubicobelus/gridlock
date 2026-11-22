// Browser storage. Every access is wrapped; the game works without it.
const PK = 'commute.progress', RK = 'commute.resume';

export function loadProgress() {
  const d = { best: {}, unlocked: [], volume: 0.7, tutorialDone: false };
  try {
    const o = JSON.parse(localStorage.getItem(PK) || 'null');
    if (o && typeof o === 'object') {
      if (o.best && typeof o.best === 'object') d.best = o.best;
      if (Array.isArray(o.unlocked)) d.unlocked = o.unlocked;
      if (typeof o.volume === 'number') d.volume = Math.min(1, Math.max(0, o.volume));
      d.tutorialDone = !!o.tutorialDone;
    }
  } catch (e) { /* storage unavailable */ }
  return d;
}
export function saveProgress(p) { try { localStorage.setItem(PK, JSON.stringify(p)); } catch (e) { /* ignore */ } }

export function loadResume() {
  try { const o = JSON.parse(localStorage.getItem(RK) || 'null'); return o && o.state ? o : null; } catch (e) { return null; }
}
export function saveResume(mapId, state, day) { try { localStorage.setItem(RK, JSON.stringify({ mapId, state, day, at: Date.now() })); } catch (e) { /* ignore */ } }
export function clearResume() { try { localStorage.removeItem(RK); } catch (e) { /* ignore */ } }
