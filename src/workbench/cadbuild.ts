// CAD model of a Modeller design: a boundary representation (faces, edges, vertices), never a triangle mesh.
//  • vase / pendant / shade / bowl: the outer and inner walls are B-spline surfaces fitted through the
//    design's own surface function (shape, section, twist, relief) and refined until they sit within
//    `tol` of it; rim, base and floor are planes; the lamp seat is its own solid. Corners of the
//    section (faceted, star, teeth…) are patch boundaries, so they stay sharp edges.
//  • coaster plates, case and stand: planar faces (coplanar triangles of the exact cut tessellation are merged
//    into one face with true straight edges).
// The mesh formats (STL, 3MF, OBJ, PLY, AMF) are tessellations of the same design (see meshbuild.ts).
import { boundary, evalSurface, fitSurface, type BSplineSurface } from '../io/bspline';
import { weld } from '../io/modelexport';
import type { CadEdge, CadFace, CadSolid, CadUse, CadVertex, Pt3 } from '../io/step';
import { makeInner, surfaceParts, twistAt, type Design } from './design';
import { isStandPart, seatOf } from './fitting';
import { exportSolids, finestFeature, type ExportScope } from './meshbuild';
import { progress } from '../cad/progress';

const TAU = Math.PI * 2;
type PointFn = (z: number, a: number) => Pt3;

// ── angular patches of a wall (in the untwisted pattern frame `a`)
interface APatch { c0: number; c1: number; strip: boolean; a0: number; a1: number }
interface ASpec { ncol: number; patches: APatch[]; nudge: boolean; /** samples clustered towards each patch end (sections with cusps of infinite slope: petal, flower, fluted) */ graded?: boolean }

/** Where the section has corners or cusps; the wall is cut there so every one stays a sharp edge. */
export function angularSpec(d: Pick<Design, 'section' | 'sides'>): ASpec {
  const n = Math.max(3, Math.round(d.sides));
  if (d.section === 'teeth') {
    const step = TAU / n, patches: APatch[] = [];
    for (let k = 0; k < n; k++) {
      patches.push({ c0: 2 * k, c1: 2 * k + 1, strip: false, a0: k * step, a1: (k + 1) * step });
      patches.push({ c0: 2 * k + 1, c1: (2 * k + 2) % (2 * n), strip: true, a0: (k + 1) * step, a1: (k + 1) * step });
    }
    return { ncol: 2 * n, patches, nudge: true };
  }
  let breaks: number[];
  switch (d.section) {
    case 'faceted': breaks = Array.from({ length: n }, (_, k) => (k * TAU) / n); break;
    case 'star': breaks = Array.from({ length: 2 * n }, (_, k) => (k * Math.PI) / n); break;
    case 'petal': case 'flower': breaks = Array.from({ length: n }, (_, k) => ((2 * k + 1) * Math.PI) / n); break;
    case 'fluted': breaks = Array.from({ length: 2 * n }, (_, k) => ((Math.PI / 2 + k * Math.PI) / n)); break;
    case 'square': breaks = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4); break;
    default: breaks = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  }
  breaks = [...new Set(breaks.map((b) => Math.round(((b % TAU) + TAU) % TAU * 1e12) / 1e12))].sort((x, y) => x - y);
  if (breaks[0] > 1e-9) breaks.unshift(0);
  const patches = breaks.map((b, j) => ({ c0: j, c1: (j + 1) % breaks.length, strip: false, a0: b, a1: j + 1 < breaks.length ? breaks[j + 1] : TAU }));
  return { ncol: breaks.length, patches, nudge: false, graded: d.section === 'petal' || d.section === 'flower' || d.section === 'fluted' };
}
export const uniformSpec = (n: number): ASpec => ({ ncol: n, nudge: false, patches: Array.from({ length: n }, (_, j) => ({ c0: j, c1: (j + 1) % n, strip: false, a0: (j * TAU) / n, a1: ((j + 1) * TAU) / n })) });

// ── fitting one wall
const DELTA = 1e-7;
/** Angle at parameter u in [0, 1] of a patch: uniform, or graded (cosine spacing) so samples crowd into the cusps at the patch ends. */
function angleU(ap: ASpec, p: APatch, u: number, k: number, na: number): number {
  if (p.strip) return k === 0 ? p.a0 - DELTA : p.a1 + DELTA;
  const g = ap.graded ? (1 - Math.cos(Math.PI * u)) / 2 : u, a = p.a0 + (p.a1 - p.a0) * g;
  return ap.nudge ? (k === 0 ? a + DELTA : k === na - 1 ? a - DELTA : a) : a;
}
const angleAt = (ap: ASpec, p: APatch, k: number, na: number): number => angleU(ap, p, k / (na - 1), k, na);
const linspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, k) => (k === 0 ? a : k === n - 1 ? b : a + ((b - a) * k) / (n - 1)));

interface Wall { S: BSplineSurface[][]; zb: number[]; ap: ASpec; dev: number }
export interface FitOpts { tol: number; stepZ: number; stepA: number; cap: number; iters: number }

function fitWall(P: PointFn, zb: number[], ap: ASpec, R: number, o: FitOpts): Wall {
  const Kz = zb.length - 1, Kp = ap.patches.length;
  const nz = Array.from({ length: Kz }, (_, i) => Math.min(500, Math.max(6, Math.ceil((zb[i + 1] - zb[i]) / o.stepZ) + 1)));
  const na = ap.patches.map((p) => (p.strip ? 2 : Math.min(500, Math.max(6, Math.ceil(((p.a1 - p.a0) * R) / o.stepA) + 1))));
  const S: (BSplineSurface | null)[][] = Array.from({ length: Kz }, () => new Array(Kp).fill(null));
  const used: [number, number][][] = Array.from({ length: Kz }, () => new Array(Kp).fill([0, 0]));
  let dev = 0;
  for (let it = 0; ; it++) {
    progress('Fitting surfaces', Math.min(0.95, it / (o.iters + 1)));
    for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) {
      if (S[i][j] && used[i][j][0] === nz[i] && used[i][j][1] === na[j]) continue;
      const zs = linspace(zb[i], zb[i + 1], nz[i]), p = ap.patches[j], nu = na[j], pts = new Float64Array(nu * nz[i] * 3);
      for (let iu = 0; iu < nu; iu++) { const a = angleAt(ap, p, iu, nu); for (let iv = 0; iv < zs.length; iv++) { const q = P(zs[iv], a); pts.set(q, (iu * zs.length + iv) * 3); } }
      S[i][j] = fitSurface(pts, nu, zs.length); used[i][j] = [nz[i], na[j]];
    }
    // how far is each patch from the true surface, midway between its samples?
    const growZ = new Set<number>(), growA = new Set<number>(); dev = 0;
    let total = 0; for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) total += nz[i] * na[j];
    const tmp = [0, 0, 0];
    for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) {
      const s = S[i][j]!, p = ap.patches[j], zs = linspace(zb[i], zb[i + 1], nz[i]), nu = na[j];
      const strideZ = Math.max(1, Math.floor((nu * (nz[i] - 1)) / 160)), strideA = Math.max(1, Math.floor((nz[i] * (nu - 1)) / 160));
      let dz = 0, da = 0, c = 0;
      for (let iu = 0; iu < nu; iu++) for (let iv = 0; iv < nz[i] - 1; iv++) {
        if ((c++ % strideZ) !== 0) continue;
        const zm = (zs[iv] + zs[iv + 1]) / 2, e = P(zm, angleAt(ap, p, iu, nu)), f = evalSurface(s, iu / (nu - 1), (iv + 0.5) / (nz[i] - 1), tmp);
        dz = Math.max(dz, Math.hypot(e[0] - f[0], e[1] - f[1], e[2] - f[2]));
      }
      if (!p.strip) { c = 0; for (let iu = 0; iu < nu - 1; iu++) for (let iv = 0; iv < nz[i]; iv++) {
        if ((c++ % strideA) !== 0) continue;
        const am = angleU(ap, p, (iu + 0.5) / (nu - 1), -1, nu), e = P(zs[iv], am), f = evalSurface(s, (iu + 0.5) / (nu - 1), iv / (nz[i] - 1), tmp);
        da = Math.max(da, Math.hypot(e[0] - f[0], e[1] - f[1], e[2] - f[2]));
      } }
      dev = Math.max(dev, dz, da);
      if (dz > o.tol && nz[i] < 500) growZ.add(i);
      if (da > o.tol && na[j] < 500) growA.add(j);
    }
    if (it >= o.iters || total > o.cap || (!growZ.size && !growA.size)) break;
    for (const i of growZ) nz[i] = Math.min(500, Math.ceil(nz[i] * 1.6));
    for (const j of growA) na[j] = Math.min(500, Math.ceil(na[j] * 1.6));
  }
  return { S: S as BSplineSurface[][], zb, ap, dev };
}

// ── topology of one wall
interface WallTopo { V: CadVertex[][]; H: CadEdge[][]; E: CadEdge[][]; faces: (outward: boolean) => CadFace[] }
function wallTopo(w: Wall): WallTopo {
  const Kz = w.zb.length - 1, Kp = w.ap.patches.length, V: CadVertex[][] = Array.from({ length: Kz + 1 }, () => new Array(w.ap.ncol)), H: CadEdge[][] = Array.from({ length: Kz + 1 }, () => new Array(Kp)), E: CadEdge[][] = Array.from({ length: Kz }, () => new Array(w.ap.ncol));
  const corner = (s: BSplineSurface, iu: number, iv: number): Pt3 => { const k = (iu * s.nv + iv) * 3; return [s.ctrl[k], s.ctrl[k + 1], s.ctrl[k + 2]]; };
  for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) {
    const s = w.S[i][j], p = w.ap.patches[j];
    V[i][p.c0] ??= { p: corner(s, 0, 0) }; V[i + 1][p.c0] ??= { p: corner(s, 0, s.nv - 1) };
    V[i][p.c1] ??= { p: corner(s, s.nu - 1, 0) }; V[i + 1][p.c1] ??= { p: corner(s, s.nu - 1, s.nv - 1) };
  }
  for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) {
    const s = w.S[i][j], p = w.ap.patches[j];
    H[i][j] ??= { a: V[i][p.c0], b: V[i][p.c1], curve: boundary(s, 'v0') };
    H[i + 1][j] = { a: V[i + 1][p.c0], b: V[i + 1][p.c1], curve: boundary(s, 'v1') };
    E[i][p.c0] = { a: V[i][p.c0], b: V[i + 1][p.c0], curve: boundary(s, 'u0') };
  }
  const faces = (outward: boolean): CadFace[] => {
    const out: CadFace[] = [];
    for (let i = 0; i < Kz; i++) for (let j = 0; j < Kp; j++) {
      const c1 = w.ap.patches[j].c1;
      const use = (edge: CadEdge, fwd: boolean): CadUse => ({ edge, fwd });
      const ccw = [use(H[i][j], true), use(E[i][c1], true), use(H[i + 1][j], false), use(E[i][w.ap.patches[j].c0], false)];
      out.push({ surf: { kind: 'bspline', s: w.S[i][j] }, sense: outward, outer: outward ? ccw : ccw.map((u) => ({ edge: u.edge, fwd: !u.fwd })).reverse(), holes: [] });
    }
    return out;
  };
  return { V, H, E, faces };
}

export interface TubeIn {
  name: string; part: string; outer: PointFn; inner: PointFn; R: number;
  /** z levels cutting the outer / inner wall into patches (first = bottom, last = top; the tops must agree). */
  zo: number[]; zi: number[];
  ap: ASpec; opts: FitOpts;
}
/** A hollow solid: outer wall, inner wall, flat top, flat bottom (a ring when both walls start at the same height, otherwise a base and a floor). */
export function tube(t: TubeIn): { solid: CadSolid; dev: number; devOuter: number; devInner: number } {
  const wo = fitWall(t.outer, t.zo, t.ap, t.R, t.opts), wi = fitWall(t.inner, t.zi, t.ap, t.R * 0.9, t.opts);
  const to = wallTopo(wo), ti = wallTopo(wi);
  const Ko = t.zo.length - 1, Ki = t.zi.length - 1, Kp = t.ap.patches.length, zTop = t.zo[Ko], zBot = t.zo[0], zFloor = t.zi[0];
  const faces = [...to.faces(true), ...ti.faces(false)];
  const idx = Array.from({ length: Kp }, (_, j) => j), rev = [...idx].reverse();
  const arcs = (H: CadEdge[], order: number[], fwd: boolean): CadUse[] => order.map((j) => ({ edge: H[j], fwd }));
  const plane = (z: number, nz: number) => ({ kind: 'plane' as const, o: [0, 0, z] as Pt3, n: [0, 0, nz] as Pt3, x: [1, 0, 0] as Pt3 });
  // rim: outer boundary counter-clockwise from above, hole clockwise
  faces.push({ surf: plane(zTop, 1), sense: true, outer: arcs(to.H[Ko], idx, true), holes: [arcs(ti.H[Ki], rev, false)] });
  if (Math.abs(zFloor - zBot) < 1e-9) {
    // open bottom: ring seen from below, outer clockwise from above, hole counter-clockwise
    faces.push({ surf: plane(zBot, -1), sense: true, outer: arcs(to.H[0], rev, false), holes: [arcs(ti.H[0], idx, true)] });
  } else {
    faces.push({ surf: plane(zBot, -1), sense: true, outer: arcs(to.H[0], rev, false), holes: [] });
    faces.push({ surf: plane(zFloor, 1), sense: true, outer: arcs(ti.H[0], idx, true), holes: [] });
  }
  return { solid: { name: t.name, part: t.part, faces }, dev: Math.max(wo.dev, wi.dev), devOuter: wo.dev, devInner: wi.dev };
}

// ── a design
const DEFAULT_TOL = 0.01;
export interface CadReport { name: string; dev: number; devOuter: number; devInner: number }
export const lastReport: { items: CadReport[] } = { items: [] };

function revolved(d: Design, tol = DEFAULT_TOL): CadSolid[] {
  const H = d.height, seat = seatOf(d), open = d.openBottom || !!seat;
  const floor = open ? 0 : Math.min(H * 0.3, d.wall * 0.6 + 1.2);
  const po = surfaceParts(d, 'outer'), pi = surfaceParts(d, 'inner');
  const mk = (parts: ReturnType<typeof surfaceParts>): PointFn => (z, a) => {
    const th = a + twistAt(d, z), r = parts.radius(z, th, parts.rel(z, th));
    return [r * Math.cos(th), r * Math.sin(th), z];
  };
  const kinks = d.smoothing < 0.9 ? d.profile.map((p) => p.t * H).filter((z) => z > 0.02 * H && z < 0.98 * H).sort((x, y) => x - y) : [];
  const zo = [0, ...kinks, H], zi = [floor, ...kinks.filter((z) => z > floor + 1), H];
  const fine = finestFeature(d), relief = Number.isFinite(fine);
  const rs = Math.min(1.5, Math.max(0.4, fine / 3));
  const opts: FitOpts = { tol, stepZ: relief ? rs : 5, stepA: relief ? rs : 8, cap: 160_000, iters: 5 };
  const R = d.maxDiameter / 2;
  const t = tube({ name: d.name || 'piece', part: 'piece', outer: mk(po), inner: mk(pi), R, zo, zi, ap: angularSpec(d), opts });
  const solids = [t.solid]; lastReport.items = [{ name: t.solid.name, dev: t.dev, devOuter: t.devOuter, devInner: t.devInner }];
  if (seat) {
    const inner = makeInner(d), bury = d.wall / 2;
    const ring = tube({
      name: `${d.name || 'piece'}-seat`, part: 'seat', R,
      outer: (z, a) => { const r = Math.max(seat.holeR, inner(z, a) + bury); return [r * Math.cos(a), r * Math.sin(a), z]; },
      inner: (z, a) => [seat.holeR * Math.cos(a), seat.holeR * Math.sin(a), z],
      zo: [seat.z0, seat.z1], zi: [seat.z0, seat.z1], ap: uniformSpec(24), opts: { ...opts, tol: Math.max(tol, 0.05), stepZ: 4, stepA: 6, iters: 3 },
    });
    solids.push(ring.solid); lastReport.items.push({ name: ring.solid.name, dev: ring.dev, devOuter: ring.devOuter, devInner: ring.devInner });
  }
  return solids;
}

// ── planar-faced solid from an exact flat-cut tessellation (coaster plates, case, stand)
export function facetSolid(name: string, part: string, soup: Float32Array): CadSolid {
  const w = weld(soup), V = w.verts, T = w.tris, nt = T.length / 3;
  const verts: CadVertex[] = Array.from({ length: V.length / 3 }, (_, i) => ({ p: [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]] as Pt3 }));
  const nrm: Pt3[] = [];
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], wx = V[c] - V[a], wy = V[c + 1] - V[a + 1], wz = V[c + 2] - V[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nzz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nzz) || 1;
    nrm.push([nx / l, ny / l, nzz / l]);
  }
  const key = (a: number, b: number) => a * 4294967296 + b;
  const half = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const kk = key(T[t * 3 + k], T[t * 3 + (k + 1) % 3]); (half.get(kk) ?? half.set(kk, []).get(kk)!).push(t); }
  const parent = Int32Array.from({ length: nt }, (_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const planeD = (t: number, v: number) => nrm[t][0] * (V[v * 3] - V[T[t * 3] * 3]) + nrm[t][1] * (V[v * 3 + 1] - V[T[t * 3] * 3 + 1]) + nrm[t][2] * (V[v * 3 + 2] - V[T[t * 3] * 3 + 2]);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3], other = half.get(key(b, a));
    if (!other || other.length !== 1 || (half.get(key(a, b))?.length ?? 0) !== 1) continue;
    const u = other[0], dot = nrm[t][0] * nrm[u][0] + nrm[t][1] * nrm[u][1] + nrm[t][2] * nrm[u][2];
    const third = T[u * 3] !== a && T[u * 3] !== b ? T[u * 3] : T[u * 3 + 1] !== a && T[u * 3 + 1] !== b ? T[u * 3 + 1] : T[u * 3 + 2];
    if (dot > 1 - 1e-7 && Math.abs(planeD(t, third)) < 1e-4) parent[find(t)] = find(u);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) { const r = find(t); (groups.get(r) ?? groups.set(r, []).get(r)!).push(t); }
  const edges = new Map<number, CadEdge>();
  const edgeOf = (a: number, b: number): CadUse => {
    const lo = Math.min(a, b), hi = Math.max(a, b), k = key(lo, hi);
    let e = edges.get(k); if (!e) { e = { a: verts[lo], b: verts[hi] }; edges.set(k, e); }
    return { edge: e, fwd: a === lo };
  };
  const faces: CadFace[] = [];
  for (const tris of groups.values()) {
    const inGroup = new Set(tris), starts = new Map<number, [number, number][]>();
    for (const t of tris) for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3], opp = half.get(key(b, a));
      if (opp && opp.length === 1 && inGroup.has(opp[0])) continue;
      (starts.get(a) ?? starts.set(a, []).get(a)!).push([a, b]);
    }
    const n = nrm[tris[0]], t0 = tris[0], o: Pt3 = verts[T[t0 * 3]].p;
    let xv: Pt3 = [V[T[t0 * 3 + 1] * 3] - o[0], V[T[t0 * 3 + 1] * 3 + 1] - o[1], V[T[t0 * 3 + 1] * 3 + 2] - o[2]];
    const xl = Math.hypot(...xv) || 1; xv = [xv[0] / xl, xv[1] / xl, xv[2] / xl];
    const ey: Pt3 = [n[1] * xv[2] - n[2] * xv[1], n[2] * xv[0] - n[0] * xv[2], n[0] * xv[1] - n[1] * xv[0]];
    const loops: { uses: CadUse[]; pts: [number, number][]; area: number }[] = [];
    for (const list of starts.values()) while (list.length) {
      let cur = list.pop()!; const first = cur[0], seq: [number, number][] = [cur];
      for (let guard = 0; guard < 1e6 && cur[1] !== first; guard++) {
        const nx = starts.get(cur[1]); if (!nx?.length) break;
        cur = nx.pop()!; seq.push(cur);
      }
      const pts = seq.map(([a]) => { const p = verts[a].p; const dx = p[0] - o[0], dy = p[1] - o[1], dz = p[2] - o[2]; return [dx * xv[0] + dy * xv[1] + dz * xv[2], dx * ey[0] + dy * ey[1] + dz * ey[2]] as [number, number]; });
      let area = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q2 = pts[(i + 1) % pts.length]; area += p[0] * q2[1] - q2[0] * p[1]; }
      if (seq.length >= 3 && seq[seq.length - 1][1] === first) loops.push({ uses: seq.map(([a, b]) => edgeOf(a, b)), pts, area: area / 2 });
    }
    const outers = loops.filter((l) => l.area > 0), holes = loops.filter((l) => l.area <= 0);
    const inside = (pt: [number, number], poly: [number, number][]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > pt[1]) !== (poly[j][1] > pt[1]) && pt[0] < ((poly[j][0] - poly[i][0]) * (pt[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c; return c; };
    const own = new Map<typeof loops[0], typeof loops>();
    for (const hl of holes) { const host = outers.filter((ol) => inside(hl.pts[0], ol.pts)).sort((x, y) => x.area - y.area)[0]; if (host) (own.get(host) ?? own.set(host, []).get(host)!).push(hl); }
    for (const ol of outers) faces.push({ surf: { kind: 'plane', o, n, x: xv }, sense: true, outer: ol.uses, holes: (own.get(ol) ?? []).map((h) => h.uses) });
  }
  return { name, part, faces };
}

/** The CAD solids of a design: what the STEP export writes. */
export function cadSolids(d: Design, scope: ExportScope = 'all', tol = DEFAULT_TOL): CadSolid[] {
  if ((d.family === 'coaster' && d.coaster) || isStandPart(d)) return exportSolids(d, scope).map((s) => facetSolid(s.name, s.part, s.soup));
  return revolved(d, tol);
}
