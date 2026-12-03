// Shared helpers for the paint tests: a mesh with ground-truth "which wall is this triangle on", and ways to place strokes.
import { defaultDesign, floorOf, makeInner, surfaceParts, type Design, type Family } from '../../src/workbench/design';
import { buildMesh } from '../../src/workbench/meshbuild';
import { defaultPaint, newRegion, triangleSlots, type BrushStroke, type PaintKind, type PaintRegion, type PartRange } from '../../src/workbench/paint';

export type Side = 'outer' | 'inner' | 'rim' | 'under';
export interface Tri { c: [number, number, number]; n: [number, number, number]; area: number; side: Side }
export interface Mesh { soup: Float32Array; n: number; ranges: PartRange[]; tris: Tri[]; d: Design }

/** Ground truth for a revolved piece, found by stepping off the surface along its normal: if the step lands in the cavity the triangle is on the inside, else on the outside. */
export function truthSide(d: Design, c: number[], n: number[]): Side {
  const H = d.height, e = 0.6, x = c[0] + n[0] * e, y = c[1] + n[1] * e, z = c[2] + n[2] * e;
  if (c[2] > H - 0.35 && n[2] > 0.6) return 'rim';
  if (c[2] < 0.4 && n[2] < -0.6) return 'under';
  const floor = d.openBottom ? -1 : floorOf(d), r = Math.hypot(x, y), th = Math.atan2(y, x);
  if (Math.abs(n[2]) < 0.7) {   // a steep wall: the half of the wall the triangle sits in (stepping sideways off a star flank would cross the wall)
    const rc = Math.hypot(c[0], c[1]), thc = Math.atan2(c[1], c[0]), so = surfaceParts(d, 'outer'), ro = so.radius(c[2], thc, so.rel(c[2], thc)), ri = makeInner(d)(c[2], thc);
    return rc > (ro + ri) / 2 ? 'outer' : 'inner';
  }
  const cavity = z > floor && z < H && r < makeInner(d)(z, th);
  return cavity ? 'inner' : 'outer';
}

export function meshOf(d: Design, q: 'quick' | 'view' | 'export' = 'quick'): Mesh {
  const m = buildMesh(d, q as never), soup = m.position as Float32Array, n = soup.length / 9;
  const ranges = m.ranges ?? [{ part: 'piece', from: 0, to: n, ox: 0, oy: 0 }];
  const tris: Tri[] = [];
  for (let t = 0; t < n; t++) {
    const k = t * 9, ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const c: [number, number, number] = [(soup[k] + soup[k + 3] + soup[k + 6]) / 3, (soup[k + 1] + soup[k + 4] + soup[k + 7]) / 3, (soup[k + 2] + soup[k + 5] + soup[k + 8]) / 3];
    const rev = d.family !== 'coaster' && !(d.part === 'stand');
    tris.push({ c, n: [nx, ny, nz], area: l / 2, side: rev ? truthSide(d, c, [nx, ny, nz]) : 'outer' });
  }
  return { soup, n, ranges, tris, d };
}

/** The triangle of a wall nearest a height and angle: where a person would click. Returns a stroke seed (x,y,z,nx,ny,nz). */
export function clickOn(m: Mesh, side: Side, z: number, thDeg = 0): number[] {
  const th = (thDeg * Math.PI) / 180; let best = -1, bd = Infinity;
  m.tris.forEach((t, i) => { if (t.side !== side) return; const dd = Math.hypot(t.c[2] - z, (Math.atan2(t.c[1], t.c[0]) - th + 3 * Math.PI) % (2 * Math.PI) - Math.PI) ; const e = Math.abs(t.c[2] - z) + 3 * Math.abs(((Math.atan2(t.c[1], t.c[0]) - th + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * Math.hypot(t.c[0], t.c[1]) / 10 + dd * 1e-6; if (e < bd) { bd = e; best = i; } });
  const t = m.tris[best]; return [...t.c, ...t.n];
}

export const paintWith = (m: Mesh, regions: PaintRegion[], gap = 0, palette = ['#ece6dc', '#c8452d', '#2f6f9f', '#e0b43c']) => {
  m.d.paint = { ...defaultPaint(), palette, regions, ...(gap ? { gapArea: gap } : {}) };
  return triangleSlots(m.d, m.soup, m.ranges);
};
export const brush = (d: Design, slot: number, s: Partial<BrushStroke> & { p: number[] }, part = 'piece'): PaintRegion => { const r = newRegion('brush', d, slot); r.strokes = [{ r: 5, part, ...s }]; return r; };
export const fill = (d: Design, slot: number, angle: number, p: number[], same = false, part = 'piece'): PaintRegion => { const r = newRegion('fill', d, slot); r.strokes = [{ r: angle, part, p, ...(same ? { same: true } : {}) }]; return r; };
export const reg = (d: Design, kind: PaintKind, slot: number, over: Partial<PaintRegion>): PaintRegion => ({ ...newRegion(kind, d, slot), ...over });

/** What was painted: counts and area per ground-truth side, and the farthest painted centroid from a point. */
export function tally(m: Mesh, slots: Uint8Array, slot = 2, from?: number[]) {
  const per: Record<string, { n: number; area: number }> = {}; let total = 0, area = 0, far = 0, zlo = 1e9, zhi = -1e9;
  m.tris.forEach((t, i) => { if (slots[i] !== slot) return; const s = (per[t.side] ??= { n: 0, area: 0 }); s.n++; s.area += t.area; total++; area += t.area; zlo = Math.min(zlo, t.c[2]); zhi = Math.max(zhi, t.c[2]); if (from) far = Math.max(far, Math.hypot(t.c[0] - from[0], t.c[1] - from[1], t.c[2] - from[2])); });
  const sideTotal: Record<string, number> = {}; m.tris.forEach((t) => { sideTotal[t.side] = (sideTotal[t.side] ?? 0) + t.area; });
  return { per, total, area, far, zlo, zhi, sideTotal };
}
export const make = (family: Family, tweak?: (d: Design) => void): Design => { const d = defaultDesign(family); tweak?.(d); return d; };
