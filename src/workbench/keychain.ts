// Keychains: a flat plate following the artwork's outline (or a rounded rectangle / circle behind it), the artwork
// raised on top (dark = raised) and a tab with a ring hole. Cut by the coaster's exact planar prism mesher.
import { prism } from './coaster';
import { heightBytes, type HeightMap } from './reliefs';
import type { Design } from './design';

export type HolePos = 'tl' | 'top' | 'tr';
export type Backing = 'outline' | 'rect' | 'circle';
export interface KeychainSpec { width: number; base: number; relief: number; hole: number; holePos: HolePos; backing: Backing; invert: boolean; map?: HeightMap }
export const defaultKeychain = (): KeychainSpec => ({ width: 50, base: 2, relief: 1, hole: 4, holePos: 'tl', backing: 'outline', invert: false });

const MARGIN = 2, RING = 2.5, CORNER = 3;   // mm: plate beyond the artwork, material round the hole, rounded-rect corner

/** Everything the mesher needs, in mm with the artwork centred on the origin. */
export function keychainShape(k: KeychainSpec) {
  const m = k.map, b = m ? heightBytes(m) : null, W = k.width, Ha = m ? (W * m.h) / m.w : W * 0.6;
  // artwork darkness 0..1 (clamped bilinear; 0 outside the picture, also when inverted)
  const art = (x: number, y: number) => {
    if (!m || !b) return 0;
    const u = (x / W + 0.5) * m.w - 0.5, v = (0.5 - y / Ha) * m.h - 0.5;
    if (u < -0.5 || v < -0.5 || u > m.w - 0.5 || v > m.h - 0.5) return 0;
    const x0 = Math.max(0, Math.min(m.w - 1, Math.floor(u))), y0 = Math.max(0, Math.min(m.h - 1, Math.floor(v))), x1 = Math.min(m.w - 1, x0 + 1), y1 = Math.min(m.h - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, u - x0)), ty = Math.max(0, Math.min(1, v - y0)), g = (i: number, j: number) => b[j * m.w + i] / 255;
    const a = (g(x0, y0) * (1 - tx) + g(x1, y0) * tx) * (1 - ty) + (g(x0, y1) * (1 - tx) + g(x1, y1) * tx) * ty;
    return k.invert ? 1 - a : a;
  };
  // outline backing: chamfer distance (mm) from the dark pixels on a coarse grid, minus the margin
  const pad = MARGIN + 2, cell = Math.max(0.2, W / 250), X0 = -W / 2 - pad, Y0 = -Ha / 2 - pad, NX = Math.ceil((W + 2 * pad) / cell) + 1, NY = Math.ceil((Ha + 2 * pad) / cell) + 1;
  let dist: Float32Array | null = null;
  if (k.backing === 'outline' && m) {
    dist = new Float32Array(NX * NY); let any = false;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const dark = art(X0 + i * cell, Y0 + j * cell) > 0.5; dist[j * NX + i] = dark ? 0 : 1e9; any ||= dark; }
    if (!any) dist = null;
    else {
      const d1 = cell, d2 = cell * Math.SQRT2, D = dist;
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const p = j * NX + i; let v = D[p]; if (i) v = Math.min(v, D[p - 1] + d1); if (j) { v = Math.min(v, D[p - NX] + d1); if (i) v = Math.min(v, D[p - NX - 1] + d2); if (i < NX - 1) v = Math.min(v, D[p - NX + 1] + d2); } D[p] = v; }
      for (let j = NY - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) { const p = j * NX + i; let v = D[p]; if (i < NX - 1) v = Math.min(v, D[p + 1] + d1); if (j < NY - 1) { v = Math.min(v, D[p + NX] + d1); if (i < NX - 1) v = Math.min(v, D[p + NX + 1] + d2); if (i) v = Math.min(v, D[p + NX - 1] + d2); } D[p] = v; }
    }
  }
  // shortcut: chamfer distance is ~4 % off a true offset and a split artwork gives several islands (only one gets the tab); pick Rounded rectangle then
  const outlineSd = (x: number, y: number) => {
    const u = (x - X0) / cell, v = (y - Y0) / cell;
    if (u < 0 || v < 0 || u >= NX - 1 || v >= NY - 1) return 1;
    const i = Math.floor(u), j = Math.floor(v), tx = u - i, ty = v - j, D = dist!, p = j * NX + i;
    return (D[p] * (1 - tx) + D[p + 1] * tx) * (1 - ty) + (D[p + NX] * (1 - tx) + D[p + NX + 1] * tx) * ty - MARGIN;
  };
  const hw = W / 2 + MARGIN, hh = Ha / 2 + MARGIN, Rc = Math.hypot(W, Ha) / 2 + MARGIN;
  const rectSd = (x: number, y: number) => { const qx = Math.abs(x) - hw + CORNER, qy = Math.abs(y) - hh + CORNER; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - CORNER; };
  const backing = dist ? outlineSd : k.backing === 'circle' ? (x: number, y: number) => Math.hypot(x, y) - Rc : rectSd;
  const span = k.backing === 'circle' && !dist ? { x: Rc, y: Rc } : { x: hw, y: hh };
  // ring hole: nearest backing point to the chosen corner, pushed out so the tab overlaps the plate by the ring width
  const rh = k.hole / 2, rt = rh + RING, dir = k.holePos === 'top' ? [0, 1] : [k.holePos === 'tl' ? -Math.SQRT1_2 : Math.SQRT1_2, Math.SQRT1_2];
  const ax = dir[0] * span.x * 2, ay = span.y * 2;
  let px = 0, py = 0, best = Infinity;
  for (let y = -span.y; y <= span.y; y += 0.5) for (let x = -span.x; x <= span.x; x += 0.5) if (backing(x, y) < -0.5) { const dd = (x - ax) ** 2 + (y - ay) ** 2; if (dd < best) { best = dd; px = x; py = y; } }
  const hx = px + dir[0] * (rh + 0.5), hy = py + dir[1] * (rh + 0.5);
  const holeD = (x: number, y: number) => Math.hypot(x - hx, y - hy) - rh;
  const plate = (x: number, y: number) => Math.min(backing(x, y), holeD(x, y) - RING);
  const half = Math.max(span.x, span.y, Math.abs(hx) + rt, Math.abs(hy) + rt) + 1;
  return { art, plate, holeD, half };
}

/** The keychain as one solid at the origin, z from 0 to the top of the artwork. */
export function keychainMesh(d: Design, step: number) {
  const k = d.keychain!, s = keychainShape(k), LO = 0.4, HI = 0.6, T = k.base;
  const ramp = (x: number, y: number) => Math.min(1, Math.max(0, (s.art(x, y) - LO) / (HI - LO)));
  return prism({
    x0: -s.half, y0: -s.half, size: 2 * s.half, step, nC: k.map ? 4 : 2,
    evalC: (x, y, o, i) => { o[i] = s.plate(x, y); o[i + 1] = s.holeD(x, y); if (k.map) { const a = s.art(x, y); o[i + 2] = a - LO; o[i + 3] = a - HI; } },
    keep: (x, y) => s.plate(x, y) < 0 && s.holeD(x, y) > 0,
    zTop: (x, y) => (k.map && k.relief > 0 ? T + k.relief * ramp(x, y) : T), zBot: () => 0,
  });
}
