// Colour regions of a piece, the way you would paint it in Bambu Studio: a palette of filament colours and
// a list of regions (layer bands, stripes, faces, raised / carved relief, whole parts). Later regions win,
// slot 1 is the body colour. Regions live on the design (so undo, the library and saved pieces keep them);
// every triangle gets its slot from its own position and direction, whatever quality the mesh was built at.
import { floorOf, profileRadiusAt, surfaceParts, twistAt, type Design } from './design';
import { weldIds } from '../io/modelexport';
import { isStandPart } from './fitting';
import type { StepPaint } from '../io/step';

export type PaintKind = 'band' | 'stripes' | 'face' | 'relief' | 'part' | 'brush' | 'fill' | 'cadface';
/** One brush stroke: dabs of radius r (mm) on a part, stored as x,y,z (part coordinates) and the surface normal there.
 *  A fill uses the same shape: one seed (x,y,z,nx,ny,nz) and `r` = the sharpest edge in degrees the fill will not cross. */
export interface BrushStroke { r: number; part: string; p: number[]; /** sphere brush: also takes surfaces that face away */ s?: boolean; /** 'col': a stripe the full height of the piece; 'ring': a band all the way round */ v?: 'col' | 'ring'; /** fill: spread over triangles that share the seed's colour, ignoring edges */ same?: boolean }
export type PaintFace = 'outer' | 'inner' | 'top' | 'bottom';
export interface PaintRegion {
  id: string; kind: PaintKind;
  /** Palette slot, 1-based (slot 1 is the body colour). */
  slot: number; on: boolean;
  /** band / stripes: height range in mm from the bottom of the piece. */
  from?: number; to?: number;
  /** stripes: how many round the piece, share of each that is coloured (0..1), start angle (deg), follow the twist. */
  count?: number; duty?: number; phase?: number; follow?: boolean;
  face?: PaintFace;
  /** band / stripes on a vase, bowl, pendant or shade: colour only the outside or only the inside of the wall (unset: both) */
  only?: 'outer' | 'inner';
  relief?: 'raised' | 'recessed';
  /** part: 'plates' | 'case' | 'plate-N' | 'stand' | 'piece' */
  part?: string;   // also: band / stripes / face limited to one part
  /** brush: the strokes */
  strokes?: BrushStroke[];
  /** cadface: ids of whole B-rep faces of the CAD model (vase family), the same in the view and in every export */
  faces?: number[];
}
export interface PaintSet { palette: string[]; /** Layer names (index = palette index); unset: 'Body', 'Colour n' */ names?: string[]; /** Layers: hidden colours (their regions are left out of the view and every export, showing what is under them) */ hidden?: number[]; /** Layers: locked colours (no other colour paints over them) */ locked?: number[]; regions: PaintRegion[]; /** Gap fill: patches of one colour smaller than this (mm²) take the colour around them. 0 / unset: off. */ gapArea?: number }
/** One printed part inside a mesh: its triangle range and where its own origin sits (coaster plates are laid out side by side). */
export interface PartRange { part: string; from: number; to: number; ox: number; oy: number }

export const MAX_COLOURS = 16;
export const DEFAULT_PALETTE = ['#ece6dc', '#c8452d', '#2f6f9f', '#e0b43c', '#4d8b5a', '#2e3138', '#d98aa7', '#7a5aa6'];
/** Horizontal brush, one rule for the stored stroke and the live preview (unit normals). On a wall it is a band round the piece at the click's height on the same side of the wall; on a flat spot (a floor, a rim) there is no wall to follow, so it is a ring round the axis at the click's radius. */
export function ringHit(px: number, py: number, pz: number, pnx: number, pny: number, pnz: number, cx: number, cy: number, cz: number, nx: number, ny: number, nz: number, r: number): boolean {
  if (Math.abs(pnz) > 0.8) return nz * pnz > 0.5 && Math.abs(Math.hypot(cx, cy) - Math.hypot(px, py)) <= r && Math.abs(cz - pz) <= r * 3;
  const nr = (nx * cx + ny * cy) / (Math.hypot(cx, cy) || 1), nr0 = (pnx * px + pny * py) / (Math.hypot(px, py) || 1);
  return Math.abs(cz - pz) <= r && Math.abs(nr) >= 0.15 && nr * nr0 > 0;
}
export const defaultPaint = (): PaintSet => ({ palette: DEFAULT_PALETTE.slice(0, 4), regions: [] });
let uid = 0;
export const newRegion = (kind: PaintKind, d: Design, slot = 2): PaintRegion => {
  const id = `r${Date.now().toString(36)}${uid++}`, H = d.family === 'coaster' && d.coaster ? d.coaster.thickness : d.keychain ? d.keychain.base + d.keychain.relief : d.height;
  switch (kind) {
    case 'band': return { id, kind, slot, on: true, from: Math.round(H * 0.4), to: Math.round(H * 0.6) };
    case 'stripes': return { id, kind, slot, on: true, count: 12, duty: 0.5, phase: 0, follow: true };
    case 'face': return { id, kind, slot, on: true, face: 'inner' };
    case 'relief': return { id, kind, slot, on: true, relief: 'raised' };
    case 'cadface': return { id, kind, slot, on: true, faces: [] };
    case 'brush': return { id, kind, slot, on: true, strokes: [] };
    case 'fill': return { id, kind, slot, on: true, strokes: [] };
    default: return { id, kind: 'part', slot, on: true, part: d.family === 'coaster' ? 'plates' : d.family === 'keychain' ? 'keychain' : 'piece' };
  }
};

/** The regions that do something. */
export const activeRegions = (d: Design) => (d.paint?.regions ?? []).filter((r) => r.on && !d.paint?.hidden?.includes(r.slot));
export const paintActive = (d: Design) => activeRegions(d).length > 0;
/** Highest palette slot any region uses (1 when nothing is painted). */
export function slotsUsed(d: Design): number { return activeRegions(d).reduce((m, r) => Math.max(m, r.slot), 1); }

/** Which surface of a revolved piece a triangle is on: 0 outside, 1 inside (wall and floor), 2 rim, 3 underside. The wall's own slope decides, not the triangle's tilt,
 *  so the curved base of a bowl and the dome of a pendant count as the outside / inside, not as 'top' or 'bottom'. */
export function wallSider(d: Design) {
  const R = profileRadiusAt(d), H = d.height, floor = d.openBottom ? -1 : floorOf(d), plain = surfaceParts(d, 'outer');
  return (cz: number, nr: number, nz: number, r: number, th: number): 0 | 1 | 2 | 3 => {
    if (nz > 0.6 && cz > H - 0.4) return 2;
    if (nz < -0.6 && cz < 0.4) return 3;
    if (nz > 0.95 && Math.abs(cz - floor) < 0.3) return 1;
    const h = 0.5, slope = (R(Math.min(H, cz + h)) - R(Math.max(0, cz - h))) / (Math.min(H, cz + h) - Math.max(0, cz - h) || 1);
    const g = nr - nz * slope;
    if (Math.abs(g) > 0.35) return g > 0 ? 0 : 1;
    return r >= plain.radius(cz, th, 0) - d.wall / 2 ? 0 : 1;   // a flank of a deep star or flute faces sideways: the half of the wall it sits in decides
  };
}
/** Which side of the wall a click landed on, for a vase, bowl, pendant or shade; undefined on a coaster, a stand or the rim and base. */
export function sideOfHit(d: Design, p: ArrayLike<number>, n: ArrayLike<number>): 'outer' | 'inner' | undefined {
  if (d.family === 'coaster' || d.family === 'keychain' || d.part === 'stand') return undefined;
  const r = Math.hypot(p[0], p[1]) || 1, sf = wallSider(d)(p[2], (n[0] * p[0] + n[1] * p[1]) / r, n[2], r, Math.atan2(p[1], p[0]));
  return sf === 0 ? 'outer' : sf === 1 ? 'inner' : undefined;
}
export const partMatches = (want: string | undefined, part: string) =>
  want === 'plates' ? part.startsWith('plate-') : want === 'case' ? part.startsWith('case') : want ? want === part : true;

/** Palette slot (1-based) of every triangle of a soup (9 floats per triangle, design coordinates, z up). */
export function triangleSlots(d: Design, soup: ArrayLike<number>, ranges: PartRange[], faceIds?: ArrayLike<number>): Uint8Array {
  const n = soup.length / 9, out = new Uint8Array(n).fill(1);
  const regs = activeRegions(d);
  if (!regs.length || !ranges.length) return out;
  const coaster = (d.family === 'coaster' && !!d.coaster) || d.family === 'keychain', T = d.coaster?.thickness ?? d.keychain?.base ?? 0;   // keychains paint like a flat plate
  const revolved = !coaster && ranges[0].part !== 'stand';
  const needRel = revolved && regs.some((r) => r.kind === 'relief');
  const sider = revolved && regs.some((r) => r.kind === 'face' || r.kind === 'relief' || r.only) ? wallSider(d) : null;
  const outerP = needRel ? surfaceParts(d, 'outer') : null, innerP = needRel ? surfaceParts(d, 'inner') : null;
  const thr = 0.25 * Math.abs(d.relief.depth), TAU = Math.PI * 2;
  const masks = new Map<string, Uint8Array>(), locked = d.paint?.locked ?? [];
  if (regs.some((r) => r.kind === 'brush' && r.strokes?.length)) brushMasks(soup, ranges, regs, masks);
  if (regs.some((r) => r.kind === 'fill' && r.strokes?.length)) fillMasks(d, soup, ranges, regs, masks, faceIds);
  let ri = 0;
  for (let t = 0; t < n; t++) {
    while (ri < ranges.length - 1 && t >= ranges[ri].to) ri++;
    const R = ranges[ri], k = t * 9;
    const cx = (soup[k] + soup[k + 3] + soup[k + 6]) / 3 - R.ox, cy = (soup[k + 1] + soup[k + 4] + soup[k + 7]) / 3 - R.oy, cz = (soup[k + 2] + soup[k + 5] + soup[k + 8]) / 3;
    const ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const rl = Math.hypot(cx, cy) || 1, nr = (nx * cx + ny * cy) / rl;
    const top = nz > 0.6, bottom = nz < -0.6, side = !top && !bottom;
    const th = Math.atan2(cy, cx), sf = sider ? sider(cz, nr, nz, rl, th) : -1;
    let slot = 1;
    for (const r of regs) {
      let hit = false;
      switch (r.kind) {
        case 'band': hit = cz >= (r.from ?? -1e9) && cz <= (r.to ?? 1e9) && (!r.only || sf === (r.only === 'outer' ? 0 : 1)); break;
        case 'stripes': {
          if (cz < (r.from ?? -1e9) || cz > (r.to ?? 1e9)) break;
          const a = r.follow && revolved ? th - twistAt(d, cz) : th, u = (a / TAU) * Math.max(1, r.count ?? 1) + (r.phase ?? 0) / 360, f = u - Math.floor(u);
          hit = f < (r.duty ?? 0.5) && (!r.only || sf === (r.only === 'outer' ? 0 : 1)); break;
        }
        case 'face': hit = sider ? sf === (r.face === 'top' ? 2 : r.face === 'bottom' ? 3 : r.face === 'outer' ? 0 : 1) : r.face === 'top' ? top : r.face === 'bottom' ? bottom : r.face === 'outer' ? side && nr > 0.15 : side && nr < -0.15; break;
        case 'relief':
          if (coaster) hit = (R.part.startsWith('plate-') || R.part === 'keychain') && top && (r.relief === 'raised' ? cz > T + 0.05 : cz < T - 0.05);
          else if (revolved && sf <= 1) {
            const rel = (sf === 0 ? outerP! : innerP!).rel(cz, th);
            hit = r.relief === 'raised' ? rel > thr : rel < -thr;
          }
          break;
        case 'part': hit = partMatches(r.part, R.part); break;
        case 'brush': case 'fill': hit = masks.get(r.id)?.[t] === 1; break;
        case 'cadface': hit = !!faceIds && !!r.faces?.includes(faceIds[t]); break;
      }
      if (hit && r.part && r.kind !== 'part' && !partMatches(r.part, R.part)) hit = false;   // band / stripes / face limited to one part (a coaster's plates or its case)
      if (hit && (r.slot === slot || !locked.includes(slot))) slot = r.slot;   // a locked colour keeps its triangles
    }
    out[t] = slot;
  }
  if ((d.paint?.gapArea ?? 0) > 0) gapFill(soup, ranges, out, d.paint!.gapArea!);
  return out;
}

/** Distance along the wall's circumference between two points seen from the axis: a stripe at one azimuth follows the vase up its profile. */
export const arcDist = (ax: number, ay: number, bx: number, by: number) => { let d = Math.atan2(ay, ax) - Math.atan2(by, bx); d = Math.abs(d - Math.round(d / (2 * Math.PI)) * 2 * Math.PI); return d * Math.hypot(ax, ay); };
const CELL = 2, NEAREST = 4, cellKey = (x: number, y: number, z: number) => ((Math.floor(x / CELL) + 512) * 1024 + (Math.floor(y / CELL) + 512)) * 1024 + (Math.floor(z / CELL) + 512);
/** Triangles under each brush region: centroid within the dab radius and facing the same way as the surface under the brush. */
function brushMasks(soup: ArrayLike<number>, ranges: PartRange[], regs: PaintRegion[], masks: Map<string, Uint8Array>) {
  const n = soup.length / 9, grid = new Map<number, number[]>(), c = new Float32Array(n * 6), part = new Uint16Array(n);
  let ri = 0;
  for (let t = 0; t < n; t++) {
    while (ri < ranges.length - 1 && t >= ranges[ri].to) ri++;
    const R = ranges[ri], k = t * 9;
    const cx = (soup[k] + soup[k + 3] + soup[k + 6]) / 3 - R.ox, cy = (soup[k + 1] + soup[k + 4] + soup[k + 7]) / 3 - R.oy, cz = (soup[k + 2] + soup[k + 5] + soup[k + 8]) / 3;
    const ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1;
    c[t * 6] = cx; c[t * 6 + 1] = cy; c[t * 6 + 2] = cz; c[t * 6 + 3] = nx / l; c[t * 6 + 4] = ny / l; c[t * 6 + 5] = nz / l; part[t] = ri;
    const key = cellKey(cx, cy, cz) * 8 + (ri & 7);
    const b = grid.get(key); if (b) b.push(t); else grid.set(key, [t]);
  }
  const rIndex = new Map(ranges.map((r, i) => [r.part, i]));
  for (const r of regs) {
    if (r.kind !== 'brush' || !r.strokes?.length) continue;
    const m = new Uint8Array(n);
    for (const st of r.strokes) {
      const pi = rIndex.get(st.part); if (pi === undefined) continue;
      const rr = st.r * st.r, reach = Math.ceil(st.r / CELL);
      if (st.v) {   // vertical: a stripe the full height at the click; horizontal: a band all the way round at the click's height (same side of the wall)
        const seen = new Set<string>(), step = Math.max(0.5, st.r / 2);
        for (let k = 0; k + 5 < st.p.length; k += 6) {
          const px = st.p[k], py = st.p[k + 1], pz = st.p[k + 2], key = st.v === 'col' ? `${Math.round(px / step)},${Math.round(py / step)}` : `${Math.round(pz / step)}`;
          if (seen.has(key)) continue; seen.add(key);
          for (let t = 0; t < n; t++) {
            if (part[t] !== pi || m[t]) continue;
            const cx = c[t * 6], cy = c[t * 6 + 1], cz = c[t * 6 + 2], nx = c[t * 6 + 3], ny = c[t * 6 + 4], nz = c[t * 6 + 5];
            if (st.v === 'col') { if (arcDist(cx, cy, px, py) > st.r || nx * st.p[k + 3] + ny * st.p[k + 4] + nz * st.p[k + 5] < 0.3) continue; }
            else if (!ringHit(px, py, pz, st.p[k + 3], st.p[k + 4], st.p[k + 5], cx, cy, cz, nx, ny, nz, st.r)) continue;
            m[t] = 1;
          }
        }
        continue;
      }
      for (let k = 0; k + 5 < st.p.length; k += 6) {
        const px = st.p[k], py = st.p[k + 1], pz = st.p[k + 2], bx = Math.floor(px / CELL), by = Math.floor(py / CELL), bz = Math.floor(pz / CELL), look = Math.max(reach, 2);
        let near = -1, nearD = NEAREST * NEAREST;   // a dab smaller than the triangles under it still colours the triangle it landed on
        for (let ix = bx - look; ix <= bx + look; ix++) for (let iy = by - look; iy <= by + look; iy++) for (let iz = bz - look; iz <= bz + look; iz++) {
          const list = grid.get((((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512)) * 8 + (pi & 7)); if (!list) continue;
          for (const t of list) {
            if (part[t] !== pi) continue;
            const dx = c[t * 6] - px, dy = c[t * 6 + 1] - py, dz = c[t * 6 + 2] - pz, d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > rr && d2 >= nearD) continue;
            if (c[t * 6 + 3] * st.p[k + 3] + c[t * 6 + 4] * st.p[k + 4] + c[t * 6 + 5] * st.p[k + 5] < (st.s ? -0.2 : 0.3)) continue;   // the sphere wraps round an edge but never reaches the far side of a wall
            if (d2 <= rr) m[t] = 1;
            if (d2 < nearD) { nearD = d2; near = t; }
          }
        }
        if (near >= 0) m[near] = 1;
      }
    }
    masks.set(r.id, m);
  }
}

/** Bucket fill: from each seed, spread over neighbouring triangles (shared edges) until an edge is sharper than the seed's angle.
 *  Works on the triangles it is given, so the preview mesh and the export mesh each fill to the same edges. */
/** Triangle graph of a soup: normals, centroids (part coordinates), part index and the neighbour across each edge (-1: none or more than one). */
function meshGraph(soup: ArrayLike<number>, ranges: PartRange[]) {
  const n = soup.length / 9, { ids, verts } = weldIds(soup instanceof Float32Array ? soup : Float32Array.from(soup as ArrayLike<number>)), nv = verts.length / 3;
  const nrm = new Float32Array(n * 3), cen = new Float32Array(n * 3), part = new Uint16Array(n), nb = new Int32Array(n * 3).fill(-1), edge = new Map<number, number>();
  let ri = 0;
  for (let t = 0; t < n; t++) {
    while (ri < ranges.length - 1 && t >= ranges[ri].to) ri++;
    const R = ranges[ri], k = t * 9;
    const ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
    nrm[t * 3] = nx / l; nrm[t * 3 + 1] = ny / l; nrm[t * 3 + 2] = nz / l; part[t] = ri;
    cen[t * 3] = (soup[k] + soup[k + 3] + soup[k + 6]) / 3 - R.ox; cen[t * 3 + 1] = (soup[k + 1] + soup[k + 4] + soup[k + 7]) / 3 - R.oy; cen[t * 3 + 2] = (soup[k + 2] + soup[k + 5] + soup[k + 8]) / 3;
    for (let e = 0; e < 3; e++) {
      const a = ids[t * 3 + e], b = ids[t * 3 + (e + 1) % 3]; if (a === b) continue;
      const key = a < b ? a * nv + b : b * nv + a, o = edge.get(key);
      if (o === undefined) edge.set(key, t);
      else if (o >= 0) { const sa = nb[t * 3] === -1 ? 0 : nb[t * 3 + 1] === -1 ? 1 : 2, sb = nb[o * 3] === -1 ? 0 : nb[o * 3 + 1] === -1 ? 1 : 2; nb[t * 3 + sa] = o; nb[o * 3 + sb] = t; edge.set(key, -1); }   // an edge shared by a third triangle stays unjoined
    }
  }
  return { n, nrm, cen, part, nb };
}

function fillMasks(d: Design, soup: ArrayLike<number>, ranges: PartRange[], regs: PaintRegion[], masks: Map<string, Uint8Array>, faceIds?: ArrayLike<number>) {
  const { n, nrm, cen, part, nb } = meshGraph(soup, ranges);
  const rIndex = new Map(ranges.map((r, i) => [r.part, i]));
  // a fill on a vase, bowl, pendant or shade stays on its side of the wall: 0 outside (and underside), 1 inside, 2 rim (joins either)
  let wallSide: Uint8Array | null = null;
  if (d.family !== 'coaster' && ranges[0].part !== 'stand') {
    const sider = wallSider(d); wallSide = new Uint8Array(n);
    for (let t = 0; t < n; t++) { const x = cen[t * 3], y = cen[t * 3 + 1], rl = Math.hypot(x, y) || 1, sf = sider(cen[t * 3 + 2], (nrm[t * 3] * x + nrm[t * 3 + 1] * y) / rl, nrm[t * 3 + 2], rl, Math.atan2(y, x)); wallSide[t] = sf === 1 ? 1 : sf === 2 ? 2 : 0; }
  }
  regs.forEach((r, idx) => {
    if (r.kind !== 'fill' || !r.strokes?.length) return;
    const m = new Uint8Array(n), queue = new Int32Array(n);
    // 'connected same colour' reads the colours painted so far, so it is worked out from the regions before this one
    const before = r.strokes.some((x) => x.same) ? triangleSlots({ ...d, paint: { ...d.paint!, regions: regs.slice(0, idx) } }, soup, ranges, faceIds) : null;
    for (const st of r.strokes) {
      const pi = rIndex.get(st.part); if (pi === undefined || st.p.length < 6) continue;
      const [px, py, pz, sx, sy, sz] = st.p, cosA = Math.cos((Math.max(1, st.r) * Math.PI) / 180);
      let seed = -1, best = Infinity;
      for (let t = 0; t < n; t++) {
        if (part[t] !== pi || nrm[t * 3] * sx + nrm[t * 3 + 1] * sy + nrm[t * 3 + 2] * sz < 0.5) continue;
        const dx = cen[t * 3] - px, dy = cen[t * 3 + 1] - py, dz = cen[t * 3 + 2] - pz, d = dx * dx + dy * dy + dz * dz;
        if (d < best) { best = d; seed = t; }
      }
      if (seed < 0 || m[seed]) continue;
      let head = 0, tail = 0; queue[tail++] = seed; m[seed] = 1;
      while (head < tail) {
        const t = queue[head++];
        for (let e = 0; e < 3; e++) {
          const o = nb[t * 3 + e]; if (o < 0 || m[o]) continue;
          if (wallSide && wallSide[seed] < 2 && wallSide[o] < 2 && wallSide[o] !== wallSide[seed]) continue;
          if (st.same ? before![o] !== before![seed] : nrm[t * 3] * nrm[o * 3] + nrm[t * 3 + 1] * nrm[o * 3 + 1] + nrm[t * 3 + 2] * nrm[o * 3 + 2] < cosA) continue;
          m[o] = 1; queue[tail++] = o;
        }
      }
    }
    if (r.strokes.some((x) => !x.same)) closeHoles(m, nb, soup, part);
    masks.set(r.id, m);
  });
}

/** A bucket fill takes the small unfilled islands left inside it (a patch of a dense relief boxed in by steep edges), as Bambu Studio's smart fill does:
 *  unfilled triangles joined edge to edge, smaller than HOLE (25) mm² and touching only filled ones. */
const HOLE = 25;
function closeHoles(m: Uint8Array, nb: Int32Array, soup: ArrayLike<number>, part: Uint16Array) {
  const n = m.length, seen = new Uint8Array(n), stack: number[] = [], comp: number[] = [];
  const area = (t: number) => { const k = t * 9, ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2]; return 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx); };
  for (let t0 = 0; t0 < n; t0++) {
    if (m[t0] || seen[t0] || !(m[nb[t0 * 3]] || m[nb[t0 * 3 + 1]] || m[nb[t0 * 3 + 2]])) continue;   // m[-1] is undefined: falsy
    comp.length = 0; stack.length = 0; stack.push(t0); seen[t0] = 1; let a = 0, open = false;
    while (stack.length) {
      const t = stack.pop()!; comp.push(t); a += area(t);
      if (a > HOLE) { open = true; }   // too big to be a hole: keep walking so the whole outside is marked seen, once
      for (let e = 0; e < 3; e++) { const o = nb[t * 3 + e]; if (o >= 0 && !m[o] && !seen[o] && part[o] === part[t0]) { seen[o] = 1; stack.push(o); } }
    }
    if (!open) for (const t of comp) m[t] = 1;
  }
}

/** Gap fill: a patch of one colour (triangles joined edge to edge) smaller than `minArea` mm² takes the colour that surrounds it most. */
function gapFill(soup: ArrayLike<number>, ranges: PartRange[], out: Uint8Array, minArea: number) {
  const { n, nb } = meshGraph(soup, ranges), orig = out.slice(), comp = new Int32Array(n).fill(-1);
  const area = (t: number) => { const k = t * 9, ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2]; return 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx); };
  const stack: number[] = [];
  for (let t0 = 0; t0 < n; t0++) {
    if (comp[t0] >= 0) continue;
    const tris: number[] = [], slot = orig[t0]; let a = 0; comp[t0] = t0; stack.push(t0);
    while (stack.length) { const t = stack.pop()!; tris.push(t); a += area(t); for (let e = 0; e < 3; e++) { const o = nb[t * 3 + e]; if (o >= 0 && comp[o] < 0 && orig[o] === slot) { comp[o] = t0; stack.push(o); } } }
    if (a >= minArea) continue;
    const votes = new Map<number, number>();
    for (const t of tris) for (let e = 0; e < 3; e++) { const o = nb[t * 3 + e]; if (o >= 0 && orig[o] !== slot) votes.set(orig[o], (votes.get(orig[o]) ?? 0) + 1); }
    let best = slot, bv = 0; for (const [sl, v] of votes) if (v > bv) { bv = v; best = sl; }
    if (best !== slot) for (const t of tris) out[t] = best;
  }
}

/** STEP colours of a painted design: a colour needs a whole B-rep face or part, so 'part' regions and 'face' regions (outer, inner, top, bottom) are carried;
 *  layers, stripes, brush strokes, fills and relief cut across faces and stay in the mesh formats. `skipped` counts them. */
/** Band and stripe regions the STEP file can keep: revolved pieces only, and stripes only where their edges are lines of the wall's own
 *  pattern frame (they follow the twist, or there is no twist). */
const stepCuttable = (d: Design, r: PaintRegion) => d.family !== 'coaster' && !isStandPart(d) && (r.kind === 'band' || (r.kind === 'stripes' && (!!r.follow || !d.twist)));
/** Where the walls are cut so every face takes one colour: heights (mm) and pattern angles in [0, 2π). null: nothing to cut. */
export function stepCuts(d: Design): { z: number[]; a: number[] } | null {
  const regs = activeRegions(d).filter((r) => stepCuttable(d, r)); if (!regs.length) return null;
  const z: number[] = [], a: number[] = [], TAU = Math.PI * 2;
  for (const r of regs) {
    if (r.from !== undefined) z.push(r.from);
    if (r.to !== undefined) z.push(r.to);
    if (r.kind !== 'stripes') continue;
    const n = Math.max(1, r.count ?? 1), ph = (r.phase ?? 0) / 360, duty = r.duty ?? 0.5;
    if (duty <= 0 || duty >= 1) continue;   // all or nothing: no edges
    for (let k = 0; k < n; k++) for (const e of [k - ph, k + duty - ph]) { const v = ((e * TAU) / n) % TAU; a.push(v < 0 ? v + TAU : v); }
  }
  return { z, a };
}
export function stepPaint(d: Design): (StepPaint & { skipped: number }) | undefined {
  const P = d.paint; if (!P || !paintActive(d)) return undefined;
  const regs = activeRegions(d), TAU = Math.PI * 2;
  return {
    palette: P.palette, skipped: regs.filter((r) => r.kind !== 'part' && r.kind !== 'face' && !stepCuttable(d, r)).length,
    slotOf: (solid, face) => {
      let slot = 1;
      for (const r of regs) {
        let hit = false;
        if (r.kind === 'part') hit = partMatches(r.part, solid.part);
        else if (r.kind === 'face') hit = face.tag === r.face;
        else if (face.at && stepCuttable(d, r)) {   // faces without a point were not cut: bands and stripes leave them alone
          const [z, a] = face.at, flat = Number.isNaN(a);
          hit = z >= (r.from ?? -1e9) && z <= (r.to ?? 1e9) && (!r.only || r.only === face.tag);   // the floor is tagged 'inner', as the mesh paint counts it
          if (hit && r.kind === 'stripes') {
            if (flat) hit = false;   // shortcut: the flat rim, base and floor are not cut into sectors, so stripes leave them alone; cut them if that is ever wanted
            else { const u = (a / TAU) * Math.max(1, r.count ?? 1) + (r.phase ?? 0) / 360; hit = u - Math.floor(u) < (r.duty ?? 0.5); }
          }
        }
        if (hit && r.part && r.kind !== 'part' && !partMatches(r.part, solid.part)) hit = false;
        if (hit) slot = r.slot;
      }
      return slot;
    },
  };
}
