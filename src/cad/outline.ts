// The plate outline as an exact closed curve: circles are arcs, polygons are lines, every other section is cut at its
// corners and cusps and fitted with Bézier pieces from the section formula itself (see curves.ts for the tolerance).
import { sectionMul } from '../workbench/design';
import type { CoasterSet } from '../workbench/coaster';
import { angularSpec } from '../workbench/cadbuild';
import { bezierSegs, circleLoop, type Loop, type P2, type Seg } from './curves';

const TAU = Math.PI * 2;
export function outlineLoop(c: CoasterSet): Loop {
  const R = c.diameter / 2;
  if (c.section === 'round') return circleLoop(R);
  const n = Math.max(3, Math.round(c.sides));
  if (c.section === 'faceted') {
    const pt = (k: number): P2 => [R * Math.cos((k * TAU) / n), R * Math.sin((k * TAU) / n)];
    return { start: pt(0), segs: Array.from({ length: n }, (_, k) => ({ k: 'L', to: pt(k + 1 === n ? 0 : k + 1) }) as Seg) };
  }
  const spec = angularSpec(c), nudge = 1e-9;
  const at = (th: number): P2 => { const r = R * sectionMul(c, th); return [r * Math.cos(th), r * Math.sin(th)]; };
  const segs: Seg[] = [];
  let start: P2 | null = null;
  for (const p of spec.patches) {
    if (p.strip) { // a jump in radius at one angle (teeth): a straight radial line
      const to = at(p.a1 + (spec.nudge ? nudge : 0)); segs.push({ k: 'L', to }); continue;
    }
    const a0 = p.a0 + (spec.nudge ? nudge : 0), a1 = p.a1 - (spec.nudge ? nudge : 0);
    start ??= at(a0);
    segs.push(...bezierSegs(at, a0, a1));
  }
  // close exactly on the first point
  const last = segs[segs.length - 1]; last.to = start!; if (last.k === 'P') last.ctrl[last.ctrl.length - 1] = start!;
  return { start: start!, segs };
}

// ── exact offsets of the outline: O(t) = P(t) + d·n(t), joined at corners by a round arc where the offset opens a gap and
// trimmed where the offset curves overlap. Polygons use mitres, circles stay circles.
import { offsetPolygon, polygonOf } from './curves';

interface Piece { P: (t: number) => P2; t0: number; t1: number }
const TAUV = Math.PI * 2;
function piecesOf(c: CoasterSet): Piece[] {
  const R = c.diameter / 2, spec = angularSpec(c), nu = 1e-9;
  const at = (th: number): P2 => { const r = R * sectionMul(c, th); return [r * Math.cos(th), r * Math.sin(th)]; };
  const out: Piece[] = [];
  spec.patches.forEach((p, i) => {
    if (p.strip) { const a = at(p.a1 - nu), b = at(spec.patches[(i + 1) % spec.patches.length].a0 + nu); out.push({ P: (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], t0: 0, t1: 1 }); }
    else out.push({ P: at, t0: p.a0 + (spec.nudge ? nu : 0), t1: p.a1 - (spec.nudge ? nu : 0) });
  });
  return out;
}
const dd = (P: (t: number) => P2, t: number, h: number): P2 => { const a = P(t + h), b = P(t - h); return [(a[0] - b[0]) / (2 * h), (a[1] - b[1]) / (2 * h)]; };
function tangent(pc: Piece, t: number, atEnd: 0 | 1): P2 {
  const e = (pc.t1 - pc.t0) * 1e-6, tt = atEnd ? pc.t1 - e : pc.t0 + e, d = dd(pc.P, tt, e), l = Math.hypot(d[0], d[1]) || 1; return [d[0] / l, d[1] / l];
}
const normal = (t: P2): P2 => [t[1], -t[0]];   // right-hand normal of a counter-clockwise curve points outward

import { areaTotal, offset as clipOffset, toInt, SCALE } from '../engine/clipper';
import { fitPolyline, loopPoints, polyArea } from './trace';
export const offsetNotes: string[] = [];

/** Exact offset when it is clean, otherwise the Clipper offset (0.1 µm grid) refitted with curves within 5 µm; the loop and whether it is the exact form. */
export function offsetLoopSafe(c: CoasterSet, d: number): { loop: Loop; exact: boolean } {
  const base = outlineLoop(c);
  let loop: Loop | null = null;
  try { loop = c.section === 'teeth' ? null : offsetLoopAnalytic(c, d); } catch { loop = null; }   // teeth: radial steps make the analytic joins ambiguous, use the polygon offset
  const pts = loopPoints(base, 48), paths = [pts.map(([x, y]) => ({ X: toInt(x), Y: toInt(y) }))];
  const ref = clipOffset(paths as never, d, 'round');
  const refArea = areaTotal(ref);
  if (loop && (c.section === 'round' || c.section === 'faceted')) return { loop, exact: true };
  if (loop) {
    const a = polyArea(loopPoints(loop, 24));
    if (a > 0 && Math.abs(a - refArea) / refArea < 5e-4) return { loop, exact: true };
  }
  const best = [...ref].sort((p, q) => Math.abs(q.length) - Math.abs(p.length))[0];
  let poly = best.map((q) => [q.X / SCALE, q.Y / SCALE] as P2);
  if (polyArea(poly) < 0) poly = poly.reverse();
  return { loop: fitPolyline(poly, 5e-3), exact: false };
}
export function offsetLoopOf(c: CoasterSet, d: number): Loop { return offsetLoopSafe(c, d).loop; }

function offsetLoopAnalytic(c: CoasterSet, d: number): Loop {
  const R = c.diameter / 2;
  if (d === 0) return outlineLoop(c);
  if (c.section === 'round') return circleLoop(R + d);
  const base = outlineLoop(c);
  if (c.section === 'faceted') { const poly = polygonOf(base)!; const o = offsetPolygon(poly, d); return { start: o[0], segs: o.map((_, i) => ({ k: 'L', to: o[(i + 1) % o.length] }) as Seg) }; }
  const pcs = piecesOf(c), n = pcs.length;
  const Od = (pc: Piece) => (t: number): P2 => { const e = (pc.t1 - pc.t0) * 1e-6, tt = Math.min(pc.t1 - e, Math.max(pc.t0 + e, t)), tg = dd(pc.P, tt, e), l = Math.hypot(tg[0], tg[1]) || 1, nm = normal([tg[0] / l, tg[1] / l]), p = pc.P(t); return [p[0] + nm[0] * d, p[1] + nm[1] * d]; };
  // trimmed parameter ranges and the joins between neighbours
  const lo = pcs.map((p) => p.t0), hi = pcs.map((p) => p.t1);
  const joins: (Seg | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const A = pcs[i], B = pcs[(i + 1) % n], tA = tangent(A, A.t1, 1), tB = tangent(B, B.t0, 0), cross = tA[0] * tB[1] - tA[1] * tB[0];
    if (Math.abs(cross) < 1e-4 && tA[0] * tB[0] + tA[1] * tB[1] > 0) continue;   // smooth joint (numeric tangents agree to ~1e-6, a real corner turns far more)
    const J = A.P(A.t1);
    if (cross * d > 0) {   // gap: round join around the corner point
      const nA = normal(tA), nB = normal(tB), mx = nA[0] + nB[0], my = nA[1] + nB[1], ml = Math.hypot(mx, my);
      const s = Math.sign(d), mid: P2 = ml < 1e-9 ? [J[0] + nA[0] * d, J[1] + nA[1] * d] : [J[0] + (mx / ml) * Math.abs(d) * s, J[1] + (my / ml) * Math.abs(d) * s];
      joins[i] = { k: 'A', mid, to: [J[0] + nB[0] * d, J[1] + nB[1] * d] };
    } else {                // overlap: intersect the two offset curves near the joint
      const OA = Od(A), OB = Od(B);
      let ta = A.t1 - (A.t1 - A.t0) * 0.02, tb = B.t0 + (B.t1 - B.t0) * 0.02;
      for (let it = 0; it < 60; it++) {
        const pa = OA(ta), pb = OB(tb), fx = pa[0] - pb[0], fy = pa[1] - pb[1];
        if (Math.hypot(fx, fy) < 1e-10) break;
        const ea = (A.t1 - A.t0) * 1e-6, eb = (B.t1 - B.t0) * 1e-6, da = dd(OA, ta, ea), db = dd(OB, tb, eb);
        const det = da[0] * -db[1] - da[1] * -db[0]; if (Math.abs(det) < 1e-14) break;
        ta -= (fx * -db[1] - fy * -db[0]) / det; tb -= (da[0] * fy - da[1] * fx) / det;
        ta = Math.min(A.t1, Math.max(A.t0, ta)); tb = Math.min(B.t1, Math.max(B.t0, tb));
      }
      hi[i] = ta; lo[(i + 1) % n] = tb;
    }
  }
  const segs: Seg[] = []; let start: P2 | null = null; let cur: P2 | null = null;
  for (let i = 0; i < n; i++) {
    const pc = pcs[i], O = Od(pc), isLine = pc.t0 === 0 && pc.t1 === 1 && i >= 0 && false;
    void isLine;
    const a = O(lo[i]); start ??= a; cur = a;
    const first = segs.length === 0;
    if (!first) {
      const prev = segs[segs.length - 1], g = Math.hypot(prev.to[0] - a[0], prev.to[1] - a[1]);
      if (g > 1e-4) segs.push({ k: 'L', to: a });
      else if (g > 0) { prev.to = a; if (prev.k === 'P') prev.ctrl[prev.ctrl.length - 1] = a; }   // joints agree to well under a micron: make them exactly equal
    }
    const strip = (pc.t0 === 0 && pc.t1 === 1);
    if (strip) segs.push({ k: 'L', to: O(hi[i]) }); else segs.push(...bezierSegs(O, lo[i], hi[i]));
    const j = joins[i]; if (j) segs.push(j);
    void cur;
  }
  const lastSeg = segs[segs.length - 1]; lastSeg.to = start!; if (lastSeg.k === 'P') lastSeg.ctrl[lastSeg.ctrl.length - 1] = start!;
  return { start: start!, segs };
}
