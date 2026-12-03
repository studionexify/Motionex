// Keychains: a flat plate (following the artwork's outline, or a set shape sized by you), the artwork or text raised on top,
// carved into it or cut through it, an optional raised border, and a ring hole (on a tab or inside the plate).
// Cut by the coaster's exact planar prism mesher: every height step has its own cut channel, so the walls are vertical.
import { prism } from './coaster';
import { heightBytes, type HeightMap } from './reliefs';
import type { Design } from './design';

export type HolePos = 'tl' | 'top' | 'tr' | 'left' | 'right' | 'none';
export type HoleKind = 'tab' | 'inside';
export type Backing = 'outline' | 'rect' | 'capsule' | 'circle' | 'oval' | 'hexagon' | 'star' | 'heart';
export type ArtMode = 'raised' | 'engraved' | 'cut';
export interface KeychainSpec {
  /** artwork width (mm); its height follows the picture's aspect */
  width: number; base: number; relief: number; hole: number; holePos: HolePos; backing: Backing; invert: boolean; map?: HeightMap;
  source?: 'image' | 'text'; text?: string; font?: string;
  /** raised on the plate, carved into it (relief = depth) or cut through it */
  mode?: ArtMode;
  /** plate beyond the artwork (auto size), rounded-rectangle corner radius, material round the hole (mm) */
  margin?: number; corner?: number; ring?: number; holeKind?: HoleKind;
  /** fixed plate size (mm); 0 = sized to the artwork + margin */
  plateW?: number; plateH?: number;
  /** raised border: width and height (mm); 0 = none */
  border?: number; borderH?: number;
}
export const defaultKeychain = (): Required<Omit<KeychainSpec, 'map'>> & { map?: HeightMap } => ({
  width: 50, base: 2, relief: 1, hole: 4, holePos: 'tl', backing: 'outline', invert: false,
  source: 'image', text: 'Name', font: 'system-ui, sans-serif', mode: 'raised', margin: 2, corner: 3, ring: 2.5, holeKind: 'tab', plateW: 0, plateH: 0, border: 0, borderH: 0.6,
});
/** Older saved keychains lack the newer fields. */
export const keychainSpec = (k: KeychainSpec) => ({ ...defaultKeychain(), ...k });

/** Unit shapes (bounding box exactly [-1, 1]²), scaled to the plate box. */
const unitPoly = (pts: number[][]) => { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys); return pts.flatMap(([x, y]) => [(2 * (x - x0)) / (x1 - x0) - 1, (2 * (y - y0)) / (y1 - y0) - 1]); };
const ring = (n: number, f: (t: number) => number[]) => Array.from({ length: n }, (_, i) => f((i / n) * Math.PI * 2));
const SHAPES: Partial<Record<Backing, { poly: number[]; grow: number }>> = {   // grow: auto box over the artwork box (art + margin)
  oval: { poly: unitPoly(ring(160, (t) => [Math.cos(t), Math.sin(t)])), grow: Math.SQRT2 },
  hexagon: { poly: unitPoly(ring(6, (t) => [Math.cos(t + Math.PI / 2), Math.sin(t + Math.PI / 2)])), grow: 1.3 },
  star: { poly: unitPoly(ring(10, (t) => { const r = Math.round(t / (Math.PI / 5)) % 2 ? 0.5 : 1; return [r * Math.cos(t + Math.PI / 2), r * Math.sin(t + Math.PI / 2)]; })), grow: 2 },
  heart: { poly: unitPoly(ring(120, (t) => [16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)])), grow: 1.6 },
};
/** Exact signed distance (mm) to a polygon given as x,y pairs. */
function polySd(P: number[], x: number, y: number) {
  const n = P.length / 2; let d = Infinity, s = 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = P[i * 2], ay = P[i * 2 + 1], bx = P[j * 2], by = P[j * 2 + 1], ex = bx - ax, ey = by - ay, wx = x - ax, wy = y - ay;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey))), dx = wx - ex * t, dy = wy - ey * t;
    d = Math.min(d, dx * dx + dy * dy);
    const c1 = y >= ay, c2 = y < by, c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}

/** Everything the mesher needs, in mm with the artwork centred on the origin. `box` is the plate's exact footprint. */
export function keychainShape(spec: KeychainSpec) {
  const k = keychainSpec(spec), m = k.map, b = m ? heightBytes(m) : null, W = k.width, Ha = m ? (W * m.h) / m.w : W * 0.6, MARGIN = k.margin, RING = k.ring;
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
  let dist: Float32Array | null = null; const ob = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  if (k.backing === 'outline' && m) {
    dist = new Float32Array(NX * NY); let any = false;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const x = X0 + i * cell, y = Y0 + j * cell, dark = art(x, y) > 0.5; dist[j * NX + i] = dark ? 0 : 1e9; any ||= dark;
      if (dark) { ob.x0 = Math.min(ob.x0, x); ob.x1 = Math.max(ob.x1, x); ob.y0 = Math.min(ob.y0, y); ob.y1 = Math.max(ob.y1, y); }
    }
    if (!any) dist = null;
    else {
      const d1 = cell, d2 = cell * Math.SQRT2, D = dist;
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const p = j * NX + i; let v = D[p]; if (i) v = Math.min(v, D[p - 1] + d1); if (j) { v = Math.min(v, D[p - NX] + d1); if (i) v = Math.min(v, D[p - NX - 1] + d2); if (i < NX - 1) v = Math.min(v, D[p - NX + 1] + d2); } D[p] = v; }
      for (let j = NY - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) { const p = j * NX + i; let v = D[p]; if (i < NX - 1) v = Math.min(v, D[p + 1] + d1); if (j < NY - 1) { v = Math.min(v, D[p + NX] + d1); if (i < NX - 1) v = Math.min(v, D[p + NX + 1] + d2); if (i) v = Math.min(v, D[p + NX - 1] + d2); } D[p] = v; }
    }
  }
  // shortcut: chamfer distance is ~4 % off a true offset and a split artwork gives several islands (only one gets the tab); pick a set shape then
  const outlineSd = (x: number, y: number) => {
    const u = (x - X0) / cell, v = (y - Y0) / cell;
    if (u < 0 || v < 0 || u >= NX - 1 || v >= NY - 1) return 1;
    const i = Math.floor(u), j = Math.floor(v), tx = u - i, ty = v - j, D = dist!, p = j * NX + i;
    return (D[p] * (1 - tx) + D[p + 1] * tx) * (1 - ty) + (D[p + NX] * (1 - tx) + D[p + NX + 1] * tx) * ty - MARGIN;
  };
  // set shapes: half sizes of the plate box, from the fixed size or the artwork + margin
  const shape = dist ? 'outline' : k.backing === 'outline' ? 'rect' : k.backing, ax = W / 2 + MARGIN, ay = Ha / 2 + MARGIN;
  let hw: number, hh: number;
  if (shape === 'circle') { const R = k.plateW > 0 ? k.plateW / 2 : Math.hypot(W, Ha) / 2 + MARGIN; hw = hh = R; }
  else { const g = SHAPES[shape]?.grow ?? 1; hw = k.plateW > 0 ? k.plateW / 2 : ax * g; hh = k.plateH > 0 ? k.plateH / 2 : ay * g; }
  const rc = shape === 'capsule' ? Math.min(hw, hh) : Math.max(0, Math.min(k.corner, hw, hh));
  const rectSd = (x: number, y: number) => { const qx = Math.abs(x) - hw + rc, qy = Math.abs(y) - hh + rc; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rc; };
  const P = SHAPES[shape]?.poly.map((v, i) => v * (i % 2 ? hh : hw));
  const backing = dist ? outlineSd : shape === 'circle' ? (x: number, y: number) => Math.hypot(x, y) - hw : P ? (x: number, y: number) => polySd(P, x, y) : rectSd;
  const span = dist ? { x: Math.max(-ob.x0, ob.x1) + MARGIN, y: Math.max(-ob.y0, ob.y1) + MARGIN } : { x: hw, y: hh };
  const box = dist ? { x0: ob.x0 - MARGIN, x1: ob.x1 + MARGIN, y0: ob.y0 - MARGIN, y1: ob.y1 + MARGIN } : { x0: -hw, x1: hw, y0: -hh, y1: hh };
  // ring hole: the backing point nearest the chosen side; a tab hole sits just outside it, an inside hole far enough in to keep the ring
  const rh = k.hole / 2, rt = rh + RING, noHole = k.holePos === 'none', inside = k.holeKind === 'inside';
  const dirs: Record<HolePos, number[]> = { tl: [-Math.SQRT1_2, Math.SQRT1_2], top: [0, 1], tr: [Math.SQRT1_2, Math.SQRT1_2], left: [-1, 0], right: [1, 0], none: [0, 1] };
  const dir = dirs[k.holePos], tx = dir[0] * span.x * 2, ty = dir[1] * span.y * 2, need = inside ? -rt : -0.5;
  let px = 0, py = 0, best = Infinity;
  if (!noHole) for (let y = -span.y; y <= span.y; y += 0.5) for (let x = -span.x; x <= span.x; x += 0.5) if (backing(x, y) < need) { const dd = (x - tx) ** 2 + (y - ty) ** 2; if (dd < best) { best = dd; px = x; py = y; } }
  const hx = inside ? px : px + dir[0] * (rh + 0.5), hy = inside ? py : py + dir[1] * (rh + 0.5);
  const holeD = noHole ? () => 1e3 : (x: number, y: number) => Math.hypot(x - hx, y - hy) - rh;
  const plate = noHole || inside ? backing : (x: number, y: number) => Math.min(backing(x, y), holeD(x, y) - RING);
  if (!noHole && !inside) { box.x0 = Math.min(box.x0, hx - rt); box.x1 = Math.max(box.x1, hx + rt); box.y0 = Math.min(box.y0, hy - rt); box.y1 = Math.max(box.y1, hy + rt); }
  const half = Math.max(-box.x0, box.x1, -box.y0, box.y1) + 1;
  return { art, plate, holeD, half, box, hole: noHole ? null : { x: hx, y: hy, d: k.hole } };
}

/** Overall size (mm): plate footprint and the tallest point. */
export function keychainSize(spec: KeychainSpec) {
  const k = keychainSpec(spec), { box } = keychainShape(k), top = k.mode === 'raised' && k.map ? k.relief : 0;
  return { w: box.x1 - box.x0, h: box.y1 - box.y0, t: k.base + Math.max(top, k.border > 0 ? k.borderH : 0) };
}

/** The keychain as one solid at the origin, z from 0 to the top of the artwork. */
export function keychainMesh(d: Design, step: number) {
  const k = keychainSpec(d.keychain!), s = keychainShape(k), LO = 0.4, HI = 0.6, T = k.base, art = !!k.map && (k.mode === 'cut' || k.relief > 0);
  const depth = Math.min(k.relief, T - 0.4), bw = k.border > 0 ? k.border : 0, bh = bw ? k.borderH : 0;
  const ramp = (x: number, y: number) => Math.min(1, Math.max(0, (s.art(x, y) - LO) / (HI - LO)));
  // cut channels: plate edge, hole, artwork edges (one for a cut-through, two for the ramp of raised / carved), border inner edge
  const ch: ((x: number, y: number) => number)[] = [s.plate, s.holeD];
  if (art) { if (k.mode === 'cut') ch.push((x, y) => s.art(x, y) - 0.5); else ch.push((x, y) => s.art(x, y) - LO, (x, y) => s.art(x, y) - HI); }
  if (bw) ch.push((x, y) => s.plate(x, y) + bw);
  return prism({
    x0: -s.half, y0: -s.half, size: 2 * s.half, step, nC: ch.length,
    evalC: (x, y, o, i) => { for (let c = 0; c < ch.length; c++) o[i + c] = ch[c](x, y); },
    keep: (x, y) => s.plate(x, y) < 0 && s.holeD(x, y) > 0 && !(art && k.mode === 'cut' && s.art(x, y) >= 0.5),
    zTop: (x, y) => {
      const rim = bw && s.plate(x, y) > -bw ? T + bh : T;
      if (!art || k.mode === 'cut') return rim;
      return k.mode === 'engraved' ? (rim > T ? rim : T - depth * ramp(x, y)) : Math.max(rim, T + k.relief * ramp(x, y));
    },
    zBot: () => 0,
  });
}
