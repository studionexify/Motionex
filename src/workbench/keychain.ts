// Keychains: a flat plate (following the artwork's outline, or a set shape sized by you), the artwork or text raised on top,
// carved into it or cut through it, an optional raised border, and a ring hole (on a tab or inside the plate).
// Cut by the coaster's exact planar prism mesher: every height step has its own cut channel, so the walls are vertical.
import { prism } from './coaster';
import { heightBytes, type HeightMap } from './reliefs';
import { planarPattern, type Design } from './design';
import { keepsAspect, keyShape, polySd, shapeAspect, shapeOutline } from './keyshapes';
import { offsetPolygon, type Loop, type P2 } from '../cad/curves';

export type HolePos = 'tl' | 'top' | 'tr' | 'left' | 'right' | 'none';
export type HoleKind = 'tab' | 'inside';
/** 'outline' (follows the artwork) or a shape id from keyshapes.ts */
export type Backing = string;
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
  /** shape parameters: count, ratio, rotation (degrees), corner rounding (mm, outline shapes) */
  shapeN?: number; shapeR?: number; shapeRot?: number; round?: number;
  /** surface pattern (the design's relief, as on coasters): raised or carved, and a plain margin round the edge (mm) */
  patMode?: 'raised' | 'carved'; patBorder?: number;
  /** exact outlines of text / SVG artwork (unit box, y up) and its width / height: the CAD solid is built from these */
  vec?: { loops: Loop[]; aspect: number };
}
export const defaultKeychain = (): Required<Omit<KeychainSpec, 'map' | 'vec'>> & Pick<KeychainSpec, 'map' | 'vec'> => ({
  width: 50, base: 2, relief: 1, hole: 4, holePos: 'tl', backing: 'outline', invert: false,
  source: 'image', text: 'Name', font: 'system-ui, sans-serif', mode: 'raised', margin: 2, corner: 3, ring: 2.5, holeKind: 'tab', plateW: 0, plateH: 0, border: 0, borderH: 0.6, shapeN: 0, shapeR: 0, shapeRot: 0, round: 0, patMode: 'raised', patBorder: 2,
});
/** Older saved keychains lack the newer fields. */
export const keychainSpec = (k: KeychainSpec) => ({ ...defaultKeychain(), ...k });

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
  else {
    const g = keyShape(shape)?.grow ?? 1; hw = k.plateW > 0 ? k.plateW / 2 : ax * g; hh = k.plateH > 0 ? k.plateH / 2 : ay * g;
    if (keepsAspect(shape) && !(k.plateW > 0 && k.plateH > 0)) {   // keep the picture's proportions: the box follows whichever size is set, or covers the artwork
      const A = shapeAspect(shape, k.shapeN || undefined, k.shapeR || undefined, k.shapeRot);
      if (k.plateW > 0) hh = hw / A; else if (k.plateH > 0) hw = hh * A; else { hw = Math.max(hw, hh * A); hh = hw / A; }
    }
  }
  const rc = shape === 'capsule' ? Math.min(hw, hh) : Math.max(0, Math.min(k.corner, hw, hh));
  const rectSd = (x: number, y: number) => { const qx = Math.abs(x) - hw + rc, qy = Math.abs(y) - hh + rc; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rc; };
  const P = plateOutline(k, hw, hh);
  const backing = dist ? outlineSd : shape === 'circle' ? (x: number, y: number) => Math.hypot(x, y) - hw : P ? (x: number, y: number) => polySd(P.poly, x, y) - P.round : rectSd;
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
  return { art, plate, holeD, half, box, hole: noHole ? null : { x: hx, y: hy, d: k.hole }, hw, hh, shape, rc, outline: P, W, Ha, tab: !noHole && !inside, rt };
}

/** A library shape's plate outline in mm (flat x,y pairs) for the box ±hw × ±hh, inset by the corner rounding (the plate is that inset grown back by `round`, so corners come out as arcs). */
export function plateOutline(spec: KeychainSpec, hw: number, hh: number): { poly: number[]; round: number; drawn: boolean } | null {
  const k = keychainSpec(spec), s = keyShape(k.backing); if (!s) return null;
  const u = shapeOutline(k.backing, k.shapeN || undefined, k.shapeR || undefined, k.shapeRot); if (!u) return null;
  const pts = Array.from({ length: u.length / 2 }, (_, i) => [u[i * 2] * hw, u[i * 2 + 1] * hh] as P2);
  const round = Math.max(0, Math.min(k.round, Math.min(hw, hh) * 0.45));
  return { poly: (round > 0 ? offsetPolygon(pts, -round) : pts).flat(), round, drawn: !!s.poly };   // drawn: a polygon as written (not traced)
}

/** Overall size (mm): plate footprint and the tallest point. */
export function keychainSize(spec: KeychainSpec, rl?: Design['relief']) {
  const k = keychainSpec(spec), { box } = keychainShape(k), top = k.mode === 'raised' && k.map ? k.relief : 0, pat = rl && patternOn(rl) && k.patMode !== 'carved' ? Math.min(3, Math.abs(rl.depth)) : 0;
  return { w: box.x1 - box.x0, h: box.y1 - box.y0, t: k.base + Math.max(top + (top ? pat : 0), pat, k.border > 0 ? k.borderH : 0) };
}
const patternOn = (rl: Design['relief']) => rl.kind !== 'smooth' && rl.depth !== 0 && (rl.kind !== 'image' || !!rl.map);

/** The keychain as one solid at the origin, z from 0 to the top of the artwork. */
export function keychainMesh(d: Design, step: number) {
  const k = keychainSpec(d.keychain!), s = keychainShape(k), LO = 0.4, HI = 0.6, T = k.base, art = !!k.map && (k.mode === 'cut' || k.relief > 0);
  const depth = Math.min(k.relief, T - 0.4), bw = k.border > 0 ? k.border : 0, bh = bw ? k.borderH : 0;
  const ramp = (x: number, y: number) => Math.min(1, Math.max(0, (s.art(x, y) - LO) / (HI - LO)));
  // cut channels: plate edge, hole, artwork edges (one for a cut-through, two for the ramp of raised / carved), border inner edge
  const ch: ((x: number, y: number) => number)[] = [s.plate, s.holeD];
  if (art) { if (k.mode === 'cut') ch.push((x, y) => s.art(x, y) - 0.5); else ch.push((x, y) => s.art(x, y) - LO, (x, y) => s.art(x, y) - HI); }
  if (bw) ch.push((x, y) => s.plate(x, y) + bw);
  // surface pattern, cut like a coaster's: a plain margin, the pattern eased in over one bevel, sharp patterns on their own edges
  const rl = d.relief, pOn = patternOn(rl), cell = (s.box.x1 - s.box.x0) / Math.max(1, Math.round(rl.count)), pat = pOn ? planarPattern(rl, cell) : null;
  const bev = pat ? pat.bev : 0.4, pb = k.patBorder + bw, L = pat?.sharp ? pat.levels : 0, carved = k.patMode === 'carved';
  const pdep = Math.min(Math.abs(rl.depth), carved ? T - 0.4 : 3);
  if (pat) { ch.push((x, y) => s.plate(x, y) + pb - bev / 2, (x, y) => s.plate(x, y) + pb + bev / 2); for (let l = 0; l < L; l++) for (const iso of [-bev / 2, bev / 2]) ch.push((x, y) => pat.edges(x / cell, y / cell)![l] - iso); }
  const patZ = (x: number, y: number) => { if (!pat) return T; const kk = Math.min(1, Math.max(0, -(s.plate(x, y) + pb) / bev + 0.5)); if (kk <= 0) return T; const hgt = pat.height(x / cell, y / cell) * kk; return carved ? T - pdep * hgt : T + pdep * hgt; };
  return prism({
    x0: -s.half, y0: -s.half, size: 2 * s.half, step, nC: ch.length,
    evalC: (x, y, o, i) => { for (let c = 0; c < ch.length; c++) o[i + c] = ch[c](x, y); },
    keep: (x, y) => s.plate(x, y) < 0 && s.holeD(x, y) > 0 && !(art && k.mode === 'cut' && s.art(x, y) >= 0.5),
    zTop: (x, y) => {
      if (bw && s.plate(x, y) > -bw) return T + bh;
      const base = patZ(x, y);
      if (!art || k.mode === 'cut') return base;
      return k.mode === 'engraved' ? Math.min(base, T - depth * ramp(x, y)) : Math.max(base, T + (k.relief + (pat && !carved ? pdep : 0)) * ramp(x, y));   // raised artwork stands on top of a raised pattern
    },
    zBot: () => 0,
  });
}
