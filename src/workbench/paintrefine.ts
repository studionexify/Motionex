// Painted edges that follow the paint, not the triangles: wherever two neighbouring triangles take different colours, or a stripe / band edge
// runs through a triangle, the triangle is split (red-green refinement on shared edges, so the mesh stays watertight) and the colours are worked out again.
// A few rounds bring the edge down to a fraction of a millimetre; everything away from a colour edge is left exactly as it was.
import { weldIds } from '../io/modelexport';
import { twistAt, type Design } from './design';
import { activeRegions, paintActive, triangleSlots, type PartRange } from './paint';

export interface PaintMesh { soup: Float32Array; ranges: PartRange[]; faceIds?: Uint32Array; /** per-corner normals (9 floats per triangle), kept smooth through the split */ normal?: Float32Array }
export interface RefineOptions { /** do not split triangles whose longest edge is already this short (mm) */ minEdge: number; rounds: number; maxTriangles?: number }

const TAU = Math.PI * 2;

export function refinePaint(d: Design, m: PaintMesh, opt: RefineOptions): PaintMesh & { slots: Uint8Array } {
  let cur = m, slots = triangleSlots(d, cur.soup, cur.ranges, cur.faceIds);
  const regs = activeRegions(d), coaster = d.family === 'coaster' && !!d.coaster, revolved = !coaster && m.ranges[0]?.part !== 'stand';
  const fields = regs.filter((r) => r.kind === 'band' || r.kind === 'stripes');
  const max = opt.maxTriangles ?? 8_000_000, minE2 = opt.minEdge * opt.minEdge;
  for (let round = 0; round < opt.rounds; round++) {
    const n = cur.soup.length / 9; if (n > max) break;
    const { ids, verts } = weldIds(cur.soup), nv = verts.length / 3, S = cur.soup, F = cur.faceIds;
    const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a), marked = new Set<number>(), edgeTri = new Map<number, number>();
    const nrm = new Float32Array(n * 3), longest = new Float32Array(n);
    for (let t = 0; t < n; t++) {
      const k = t * 9, ux = S[k + 3] - S[k], uy = S[k + 4] - S[k + 1], uz = S[k + 5] - S[k + 2], wx = S[k + 6] - S[k], wy = S[k + 7] - S[k + 1], wz = S[k + 8] - S[k + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
      nrm[t * 3] = nx / l; nrm[t * 3 + 1] = ny / l; nrm[t * 3 + 2] = nz / l;
      const vx = S[k + 6] - S[k + 3], vy = S[k + 7] - S[k + 4], vz = S[k + 8] - S[k + 5];
      longest[t] = Math.max(ux * ux + uy * uy + uz * uz, wx * wx + wy * wy + wz * wz, vx * vx + vy * vy + vz * vz);
      if (l / Math.sqrt(longest[t] || 1) < 0.02) longest[t] = 0;   // a sliver (< 0.02 mm across): its edges' midpoints would weld onto its neighbour's, so it is never split on its own account
    }
    const markTri = (t: number) => { if (longest[t] <= minE2) return; for (let e = 0; e < 3; e++) marked.add(key(ids[t * 3 + e], ids[t * 3 + (e + 1) % 3])); };
    for (let t = 0; t < n; t++) {
      for (let e = 0; e < 3; e++) {
        const a = ids[t * 3 + e], b = ids[t * 3 + (e + 1) % 3]; if (a === b) continue;
        const kk = key(a, b), o = edgeTri.get(kk);
        if (o === undefined) { edgeTri.set(kk, t); continue; }
        // a colour edge across a smooth join (a real crease or a CAD face boundary is already exact)
        if (slots[o] !== slots[t] && nrm[o * 3] * nrm[t * 3] + nrm[o * 3 + 1] * nrm[t * 3 + 1] + nrm[o * 3 + 2] * nrm[t * 3 + 2] > 0.7 && (!F || F[o] === F[t])) { markTri(o); markTri(t); }
      }
    }
    if (fields.length) {   // a band or stripe edge running through a triangle, even where the neighbours all share a colour
      let ri = 0;
      for (let t = 0; t < n; t++) {
        while (ri < cur.ranges.length - 1 && t >= cur.ranges[ri].to) ri++;
        const R = cur.ranges[ri], k = t * 9, z0 = S[k + 2], z1 = S[k + 5], z2 = S[k + 8], zlo = Math.min(z0, z1, z2), zhi = Math.max(z0, z1, z2);
        for (const r of fields) {
          if ((r.from !== undefined && zlo < r.from && zhi > r.from) || (r.to !== undefined && zlo < r.to && zhi > r.to)) { markTri(t); break; }
          if (r.kind === 'band' || (r.from !== undefined && zhi < r.from) || (r.to !== undefined && zlo > r.to)) continue;
          const cnt = Math.max(1, r.count ?? 1), duty = r.duty ?? 0.5, u: number[] = []; let prev = 0;
          for (let v = 0; v < 3; v++) {
            const x = S[k + v * 3] - R.ox, y = S[k + v * 3 + 1] - R.oy, z = S[k + v * 3 + 2];
            let a = Math.atan2(y, x) - (r.follow && revolved ? twistAt(d, z) : 0);
            if (v > 0) a += Math.round((prev - a) / TAU) * TAU;   // keep the three corners on one side of the seam
            prev = a; u.push((a / TAU) * cnt + (r.phase ?? 0) / 360);
          }
          const lo = Math.min(...u), hi = Math.max(...u);
          if (Math.floor(hi) !== Math.floor(lo) || Math.floor(hi - duty) !== Math.floor(lo - duty)) { markTri(t); break; }
        }
      }
    }
    if (!marked.size) break;
    cur = split(cur, ids, key, marked);
    slots = triangleSlots(d, cur.soup, cur.ranges, cur.faceIds);
  }
  return { ...cur, slots };
}

/** Bisect every marked edge: a triangle with one, two or three marked edges becomes two, three or four, so neighbours always meet at the same midpoint. */
function split(m: PaintMesh, ids: Uint32Array, key: (a: number, b: number) => number, marked: Set<number>): PaintMesh {
  const S = m.soup, N = m.normal, F = m.faceIds, n = S.length / 9, kids = new Uint8Array(n), bits = new Uint8Array(n);
  let total = 0;
  for (let t = 0; t < n; t++) {
    let b = 0; for (let e = 0; e < 3; e++) if (marked.has(key(ids[t * 3 + e], ids[t * 3 + (e + 1) % 3]))) b |= 1 << e;
    bits[t] = b; kids[t] = b === 0 ? 1 : b === 7 ? 4 : (b & (b - 1)) === 0 ? 2 : 3; total += kids[t];
  }
  const soup = new Float32Array(total * 9), normal = N ? new Float32Array(total * 9) : undefined, faceIds = F ? new Uint32Array(total) : undefined, first = new Uint32Array(n + 1);
  let o = 0;
  const P = new Float64Array(9), Q = new Float64Array(9);
  type V = ArrayLike<number>;
  const put = (t: number, a: V, an: V | null, b: V, bn: V | null, c: V, cn: V | null) => {
    soup.set(a, o * 9); soup.set(b, o * 9 + 3); soup.set(c, o * 9 + 6);
    if (normal && an && bn && cn) { normal.set(an, o * 9); normal.set(bn, o * 9 + 3); normal.set(cn, o * 9 + 6); }
    if (faceIds) faceIds[o] = F![t];
    o++;
  };
  const mid = (a: V, b: V) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const midN = (a: V, b: V) => { const x = a[0] + b[0], y = a[1] + b[1], z = a[2] + b[2], l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
  const nm = (x: V | null, y: V | null) => (x && y ? midN(x, y) : null);
  const d2 = (a: V, b: V) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  for (let t = 0; t < n; t++) {
    first[t] = o;
    const k = t * 9, b = bits[t];
    for (let i = 0; i < 9; i++) { P[i] = S[k + i]; Q[i] = N ? N[k + i] : 0; }
    if (b === 0) { put(t, P.slice(0, 3), N ? Q.slice(0, 3) : null, P.slice(3, 6), N ? Q.slice(3, 6) : null, P.slice(6, 9), N ? Q.slice(6, 9) : null); continue; }
    // rotate so the marked edges come first: edge e joins corner e and corner e+1
    let r = 0; const cnt = kids[t];
    if (cnt === 2) { while (!(b & (1 << r))) r++; }
    else if (cnt === 3) { while (!((b & (1 << r)) && (b & (1 << ((r + 1) % 3))))) r++; }
    const c = (i: number) => P.slice(((i + r) % 3) * 3, ((i + r) % 3) * 3 + 3), cn = (i: number) => (N ? Q.slice(((i + r) % 3) * 3, ((i + r) % 3) * 3 + 3) : null);
    const A = c(0), B = c(1), C = c(2), nA = cn(0), nB = cn(1), nC = cn(2);
    if (cnt === 2) { const M = mid(A, B), nM = nm(nA, nB); put(t, A, nA, M, nM, C, nC); put(t, M, nM, B, nB, C, nC); }
    else if (cnt === 3) {
      const M0 = mid(A, B), M1 = mid(B, C), n0 = nm(nA, nB), n1 = nm(nB, nC);
      put(t, M0, n0, B, nB, M1, n1);
      if (d2(A, M1) <= d2(M0, C)) { put(t, A, nA, M0, n0, M1, n1); put(t, A, nA, M1, n1, C, nC); } else { put(t, A, nA, M0, n0, C, nC); put(t, M0, n0, M1, n1, C, nC); }
    } else {
      const M0 = mid(A, B), M1 = mid(B, C), M2 = mid(C, A), n0 = nm(nA, nB), n1 = nm(nB, nC), n2 = nm(nC, nA);
      put(t, A, nA, M0, n0, M2, n2); put(t, M0, n0, B, nB, M1, n1); put(t, M2, n2, M1, n1, C, nC); put(t, M0, n0, M1, n1, M2, n2);
    }
  }
  first[n] = o;
  const ranges = m.ranges.map((r) => ({ ...r, from: first[r.from], to: first[Math.min(r.to, n)] }));
  return { soup, normal, faceIds, ranges };
}

/** Export path: a painted piece is split along its colour edges (0.3 mm floor), an unpainted one is returned as it is. */
export function refineForExport(d: Design, soup: Float32Array, ranges: PartRange[], faceIds?: Uint32Array): { soup: Float32Array; slots?: Uint8Array; faceIds?: Uint32Array } {
  if (!paintActive(d)) return { soup, faceIds };
  const r = refinePaint(d, { soup, ranges, faceIds }, { minEdge: 0.3, rounds: 3 });
  return { soup: r.soup, slots: r.slots, faceIds: r.faceIds };
}
