import { T } from './palette.js';

// World pixels: tile (x,y) starts at (x*T, y*T). The camera centre is a world point.
export class Camera {
  constructor() {
    this.x = 0; this.y = 0; this.zoom = 1; this.vw = 800; this.vh = 600;
    this.worldW = 1; this.worldH = 1; this.minZoom = 0.2; this.maxZoom = 4; this.anim = null;
  }
  setViewport(vw, vh) { this.vw = vw; this.vh = vh; }
  fit(tilesW, tilesH, padTop = 70, padBottom = 90) {
    this.worldW = tilesW * T; this.worldH = tilesH * T;
    const availH = Math.max(100, this.vh - padTop - padBottom);
    const z = Math.min(this.vw / (this.worldW + T * 2), availH / (this.worldH + T * 2));
    this.zoom = z; this.fitZoom = z;
    this.minZoom = z * 0.6; this.maxZoom = Math.max(z * 5, 2.5);
    this.x = this.worldW / 2;
    this.y = this.worldH / 2 + (padBottom - padTop) / 2 / z;
    this.anim = null;
  }
  toWorld(sx, sy) { return [(sx - this.vw / 2) / this.zoom + this.x, (sy - this.vh / 2) / this.zoom + this.y]; }
  toScreen(wx, wy) { return [(wx - this.x) * this.zoom + this.vw / 2, (wy - this.y) * this.zoom + this.vh / 2]; }
  tileAt(sx, sy) { const [wx, wy] = this.toWorld(sx, sy); return [Math.floor(wx / T), Math.floor(wy / T)]; }
  zoomAt(sx, sy, factor) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.zoom = Math.min(this.maxZoom, Math.max(this.minZoom, this.zoom * factor));
    this.x = wx - (sx - this.vw / 2) / this.zoom;
    this.y = wy - (sy - this.vh / 2) / this.zoom;
    this.clamp(); this.anim = null;
  }
  pan(dsx, dsy) { this.x -= dsx / this.zoom; this.y -= dsy / this.zoom; this.clamp(); this.anim = null; }
  clamp() {
    const m = T * 3;
    this.x = Math.min(this.worldW + m, Math.max(-m, this.x));
    this.y = Math.min(this.worldH + m, Math.max(-m, this.y));
  }
  // Move so world point (wx,wy) sits at screen fraction (fx,fy).
  animateTo(wx, wy, zoom, ms, fx = 0.5, fy = 0.5) {
    const tx = wx - (fx - 0.5) * this.vw / zoom, ty = wy - (fy - 0.5) * this.vh / zoom;
    this.anim = { x0: this.x, y0: this.y, z0: this.zoom, x1: tx, y1: ty, z1: zoom, t: 0, ms };
  }
  update(dt) {
    const a = this.anim; if (!a) return;
    a.t = Math.min(a.ms, a.t + dt);
    const k = a.t / a.ms, e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    this.x = a.x0 + (a.x1 - a.x0) * e; this.y = a.y0 + (a.y1 - a.y0) * e; this.zoom = a.z0 + (a.z1 - a.z0) * e;
    if (a.t >= a.ms) this.anim = null;
  }
}
