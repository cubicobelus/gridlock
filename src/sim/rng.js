// Seeded random (mulberry32). The state is a plain object kept inside the game, so a
// saved run continues with exactly the same numbers.
export function makeRng(seed) {
  return { s: (seed >>> 0) || 1 };
}

export function rnd(r) {
  r.s = (r.s + 0x6d2b79f5) >>> 0;
  let t = r.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function rint(r, n) {
  return Math.floor(rnd(r) * n);
}

export function rpick(r, arr) {
  return arr[rint(r, arr.length)];
}

export function shuffle(r, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rint(r, i + 1);
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}
