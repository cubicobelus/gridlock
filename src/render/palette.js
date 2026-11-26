// Shared look constants (notes/art.md). One tile = T world pixels.
export const T = 32;
export const RW = T * 0.62;      // road width
export const LANE = 5.2;         // lane offset to the right of heading
export const HLANE = 4.5;        // highway inner lane offset (px)
export const HLANE2 = 11.5;      // highway outer lane offset (px); the highway is one tile wide
export const C = {
  bg: '#0c1020', edgeTile: '#080b16', park: '#0e211e', tree: '#163a31',
  water: '#0a1a35', waterEdge: '#173563', hill: '#141a2c',
  road: '#232a3e', roadEdge: '#2f3750', rail: '#4a5576', fast: '#2e3956', sign: '#ffcf5a',
  hwy: '#2a3248', head: '#fff1c1', tail: '#ff4b3a', body: '#2a3145',
  danger: '#ff5a4e', go: '#5cffa8', text: '#e8ebf7', muted: '#8a92b2', warm: '#fff1c1',
};
export const COL = { amber: '#ffb84d', cyan: '#47d6ff', pink: '#ff7ac8', lime: '#a8e65c', violet: '#a78bff' };
export const MARK = { amber: 'circle', cyan: 'triangle', pink: 'diamond', lime: 'square', violet: 'plus' };
export const COLOUR_NAMES = { amber: 'Amber', cyan: 'Cyan', pink: 'Pink', lime: 'Lime', violet: 'Violet' };

export function glyph(ctx, kind, x, y, s, col) {
  ctx.fillStyle = col; ctx.beginPath();
  if (kind === 'circle') ctx.arc(x, y, s, 0, 7);
  else if (kind === 'triangle') { ctx.moveTo(x, y - s * 1.1); ctx.lineTo(x + s, y + s * .75); ctx.lineTo(x - s, y + s * .75); ctx.closePath(); }
  else if (kind === 'diamond') { ctx.moveTo(x, y - s * 1.15); ctx.lineTo(x + s * .9, y); ctx.lineTo(x, y + s * 1.15); ctx.lineTo(x - s * .9, y); ctx.closePath(); }
  else if (kind === 'square') ctx.roundRect(x - s * .85, y - s * .85, s * 1.7, s * 1.7, s * .3);
  else { const a = s * .38; ctx.roundRect(x - s, y - a, s * 2, a * 2, a * .6); ctx.roundRect(x - a, y - s, a * 2, s * 2, a * .6); }
  ctx.fill();
}

// Door tile of a building (tile coordinates), per the contract.
export function doorTile(b, isWork) {
  const [dx, dy] = b.door;
  if (!isWork) return [b.x + dx, b.y + dy];
  if (dy === -1) return [b.x, b.y - 1];
  if (dy === 1) return [b.x, b.y + 2];
  if (dx === -1) return [b.x - 1, b.y];
  return [b.x + 2, b.y];
}
