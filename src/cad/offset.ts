// Exact offsets of closed loops made of lines, arcs and Bézier pieces: every piece moves along its normal (O(t) = P(t) + d·n(t)),
// neighbours are joined by a round arc where the offset opens a gap and trimmed where the offsets overlap. The result has the
// same piece structure as the input, so two offsets of one loop can be lofted edge for edge.
import { bezierPoint, bezierSegs, type Loop, type P2, type Seg } from './curves';

export interface Piece { P: (t: number) => P2; t0: number; t1: number; line?: boolean }
const dd = (P: (t: number) => P2, t: number, h: number): P2 => { const a = P(t + h), b = P(t - h); return [(a[0] - b[0]) / (2 * h), (a[1] - b[1]) / (2 * h)]; };
function tangent(pc: Piece, t: number, atEnd: 0 | 1): P2 {
  const e = (pc.t1 - pc.t0) * 1e-6, tt = atEnd ? pc.t1 - e : pc.t0 + e, d = dd(pc.P, tt, e), l = Math.hypot(d[0], d[1]) || 1; return [d[0] / l, d[1] / l];
}
const normal = (t: P2): P2 => [t[1], -t[0]];   // right-hand normal of a counter-clockwise curve points outward

/** Offset a closed counter-clockwise chain of pieces by d (d > 0 grows it). */
export function offsetPieces(pcs: Piece[], d: number): Loop {
  const n = pcs.length;
  const Od = (pc: Piece) => (t: number): P2 => { const e = (pc.t1 - pc.t0) * 1e-6, tt = Math.min(pc.t1 - e, Math.max(pc.t0 + e, t)), tg = dd(pc.P, tt, e), l = Math.hypot(tg[0], tg[1]) || 1, nm = normal([tg[0] / l, tg[1] / l]), p = pc.P(t); return [p[0] + nm[0] * d, p[1] + nm[1] * d]; };
  const lo = pcs.map((p) => p.t0), hi = pcs.map((p) => p.t1), joins: (Seg | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const A = pcs[i], B = pcs[(i + 1) % n], tA = tangent(A, A.t1, 1), tB = tangent(B, B.t0, 0), cross = tA[0] * tB[1] - tA[1] * tB[0];
    if (Math.abs(cross) < 1e-4 && tA[0] * tB[0] + tA[1] * tB[1] > 0) continue;   // smooth joint
    const J = A.P(A.t1);
    if (cross * d > 0) {   // gap: round join around the corner point
      const nA = normal(tA), nB = normal(tB), mx = nA[0] + nB[0], my = nA[1] + nB[1], ml = Math.hypot(mx, my), s = Math.sign(d);
      const mid: P2 = ml < 1e-9 ? [J[0] + nA[0] * d, J[1] + nA[1] * d] : [J[0] + (mx / ml) * Math.abs(d) * s, J[1] + (my / ml) * Math.abs(d) * s];
      joins[i] = { k: 'A', mid, to: [J[0] + nB[0] * d, J[1] + nB[1] * d] };
    } else {                // overlap: intersect the two offset curves near the joint
      const OA = Od(A), OB = Od(B);
      let ta = A.t1 - (A.t1 - A.t0) * 0.02, tb = B.t0 + (B.t1 - B.t0) * 0.02;
      for (let it = 0; it < 60; it++) {
        const pa = OA(ta), pb = OB(tb), fx = pa[0] - pb[0], fy = pa[1] - pb[1];
        if (Math.hypot(fx, fy) < 1e-10) break;
        const ea = (A.t1 - A.t0) * 1e-6, eb = (B.t1 - B.t0) * 1e-6, da = dd(OA, ta, ea), db = dd(OB, tb, eb), det = da[0] * -db[1] - da[1] * -db[0];
        if (Math.abs(det) < 1e-14) break;
        ta -= (fx * -db[1] - fy * -db[0]) / det; tb -= (da[0] * fy - da[1] * fx) / det;
        ta = Math.min(A.t1, Math.max(A.t0, ta)); tb = Math.min(B.t1, Math.max(B.t0, tb));
      }
      hi[i] = ta; lo[(i + 1) % n] = tb;
    }
  }
  const segs: Seg[] = []; let start: P2 | null = null;
  for (let i = 0; i < n; i++) {
    const pc = pcs[i], O = Od(pc), a = O(lo[i]); start ??= a;
    if (segs.length) {
      const prev = segs[segs.length - 1], g = Math.hypot(prev.to[0] - a[0], prev.to[1] - a[1]);
      if (g > 1e-4) segs.push({ k: 'L', to: a });
      else if (g > 0) { prev.to = a; if (prev.k === 'P') prev.ctrl[prev.ctrl.length - 1] = a; }
    }
    if (pc.line) segs.push({ k: 'L', to: O(hi[i]) }); else segs.push(...bezierSegs(O, lo[i], hi[i]));
    const j = joins[i]; if (j) segs.push(j);
  }
  const last = segs[segs.length - 1]; last.to = start!; if (last.k === 'P') last.ctrl[last.ctrl.length - 1] = start!;
  return { start: start!, segs };
}

/** The pieces of a loop: each segment as a parametric curve over [0, 1]. */
export function piecesOfLoop(lp: Loop): Piece[] {
  const out: Piece[] = []; let cur = lp.start;
  for (const s of lp.segs) {
    const a = cur;
    if (s.k === 'L') { const b = s.to; out.push({ P: (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t0: 0, t1: 1, line: true }); }
    else if (s.k === 'B') { const pts: P2[] = [a, s.c1, s.c2, s.to]; out.push({ P: (t) => bezierPoint(pts, t), t0: 0, t1: 1 }); }
    else if (s.k === 'P') { const pts: P2[] = [a, ...s.ctrl]; out.push({ P: (t) => bezierPoint(pts, t), t0: 0, t1: 1 }); }
    else {
      const [x1, y1] = a, [x2, y2] = s.mid, [x3, y3] = s.to, dA = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
      if (Math.abs(dA) < 1e-12) { const b = s.to; out.push({ P: (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t0: 0, t1: 1, line: true }); }
      else {
        const ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / dA, uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / dA;
        const a1 = Math.atan2(y1 - uy, x1 - ux), am = Math.atan2(y2 - uy, x2 - ux), a3 = Math.atan2(y3 - uy, x3 - ux), r = Math.hypot(x1 - ux, y1 - uy), norm = (v: number) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const ccw = norm(am - a1) < norm(a3 - a1) || norm(a3 - a1) === 0, span = ccw ? norm(a3 - a1) || 2 * Math.PI : -(norm(a1 - a3) || 2 * Math.PI);
        out.push({ P: (t) => [ux + r * Math.cos(a1 + span * t), uy + r * Math.sin(a1 + span * t)], t0: 0, t1: 1 });
      }
    }
    cur = s.to;
  }
  return out;
}
export const offsetLoop = (lp: Loop, d: number): Loop => offsetPieces(piecesOfLoop(lp), d);
