// Colour regions of a piece, the way you would paint it in Bambu Studio: a palette of filament colours and
// a list of regions (layer bands, stripes, faces, raised / carved relief, whole parts). Later regions win,
// slot 1 is the body colour. Regions live on the design (so undo, the library and saved pieces keep them);
// every triangle gets its slot from its own position and direction, whatever quality the mesh was built at.
import { surfaceParts, twistAt, type Design } from './design';

export type PaintKind = 'band' | 'stripes' | 'face' | 'relief' | 'part';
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
  relief?: 'raised' | 'recessed';
  /** part: 'plates' | 'case' | 'plate-N' | 'stand' | 'piece' */
  part?: string;
}
export interface PaintSet { palette: string[]; regions: PaintRegion[] }
/** One printed part inside a mesh: its triangle range and where its own origin sits (coaster plates are laid out side by side). */
export interface PartRange { part: string; from: number; to: number; ox: number; oy: number }

export const MAX_COLOURS = 16;
export const DEFAULT_PALETTE = ['#ece6dc', '#c8452d', '#2f6f9f', '#e0b43c', '#4d8b5a', '#2e3138', '#d98aa7', '#7a5aa6'];
export const defaultPaint = (): PaintSet => ({ palette: DEFAULT_PALETTE.slice(0, 4), regions: [] });
let uid = 0;
export const newRegion = (kind: PaintKind, d: Design, slot = 2): PaintRegion => {
  const id = `r${Date.now().toString(36)}${uid++}`, H = d.family === 'coaster' && d.coaster ? d.coaster.thickness : d.height;
  switch (kind) {
    case 'band': return { id, kind, slot, on: true, from: Math.round(H * 0.4), to: Math.round(H * 0.6) };
    case 'stripes': return { id, kind, slot, on: true, count: 12, duty: 0.5, phase: 0, follow: true };
    case 'face': return { id, kind, slot, on: true, face: 'inner' };
    case 'relief': return { id, kind, slot, on: true, relief: 'raised' };
    default: return { id, kind: 'part', slot, on: true, part: d.family === 'coaster' ? 'plates' : d.family === 'shade' ? 'piece' : 'piece' };
  }
};

/** The regions that do something. */
export const activeRegions = (d: Design) => (d.paint?.regions ?? []).filter((r) => r.on);
export const paintActive = (d: Design) => activeRegions(d).length > 0;
/** Highest palette slot any region uses (1 when nothing is painted). */
export function slotsUsed(d: Design): number { return activeRegions(d).reduce((m, r) => Math.max(m, r.slot), 1); }

const partMatches = (want: string | undefined, part: string) =>
  want === 'plates' ? part.startsWith('plate-') : want === 'case' ? part.startsWith('case') : want ? want === part : true;

/** Palette slot (1-based) of every triangle of a soup (9 floats per triangle, design coordinates, z up). */
export function triangleSlots(d: Design, soup: ArrayLike<number>, ranges: PartRange[]): Uint8Array {
  const n = soup.length / 9, out = new Uint8Array(n).fill(1);
  const regs = activeRegions(d);
  if (!regs.length || !ranges.length) return out;
  const coaster = d.family === 'coaster' && !!d.coaster, T = d.coaster?.thickness ?? 0;
  const revolved = !coaster && ranges[0].part !== 'stand';
  const needRel = revolved && regs.some((r) => r.kind === 'relief');
  const outerP = needRel ? surfaceParts(d, 'outer') : null, innerP = needRel ? surfaceParts(d, 'inner') : null;
  const thr = 0.25 * Math.abs(d.relief.depth), TAU = Math.PI * 2;
  let ri = 0;
  for (let t = 0; t < n; t++) {
    while (ri < ranges.length - 1 && t >= ranges[ri].to) ri++;
    const R = ranges[ri], k = t * 9;
    const cx = (soup[k] + soup[k + 3] + soup[k + 6]) / 3 - R.ox, cy = (soup[k + 1] + soup[k + 4] + soup[k + 7]) / 3 - R.oy, cz = (soup[k + 2] + soup[k + 5] + soup[k + 8]) / 3;
    const ux = soup[k + 3] - soup[k], uy = soup[k + 4] - soup[k + 1], uz = soup[k + 5] - soup[k + 2], wx = soup[k + 6] - soup[k], wy = soup[k + 7] - soup[k + 1], wz = soup[k + 8] - soup[k + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const rl = Math.hypot(cx, cy) || 1, nr = (nx * cx + ny * cy) / rl;
    const top = nz > 0.6, bottom = nz < -0.6, side = !top && !bottom;
    const th = Math.atan2(cy, cx);
    let slot = 1;
    for (const r of regs) {
      let hit = false;
      switch (r.kind) {
        case 'band': hit = cz >= (r.from ?? -1e9) && cz <= (r.to ?? 1e9); break;
        case 'stripes': {
          if (cz < (r.from ?? -1e9) || cz > (r.to ?? 1e9)) break;
          const a = r.follow && revolved ? th - twistAt(d, cz) : th, u = (a / TAU) * Math.max(1, r.count ?? 1) + (r.phase ?? 0) / 360, f = u - Math.floor(u);
          hit = f < (r.duty ?? 0.5); break;
        }
        case 'face': hit = r.face === 'top' ? top : r.face === 'bottom' ? bottom : r.face === 'outer' ? side && nr > 0.15 : side && nr < -0.15; break;
        case 'relief':
          if (coaster) hit = R.part.startsWith('plate-') && top && (r.relief === 'raised' ? cz > T + 0.05 : cz < T - 0.05);
          else if (revolved && side && Math.abs(nr) > 0.15) {
            const rel = (nr > 0 ? outerP! : innerP!).rel(cz, th);
            hit = r.relief === 'raised' ? rel > thr : rel < -thr;
          }
          break;
        case 'part': hit = partMatches(r.part, R.part); break;
      }
      if (hit) slot = r.slot;
    }
    out[t] = slot;
  }
  return out;
}
