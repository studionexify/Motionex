// Exact 2-D curve building for CAD: a closed outline is a list of segments (straight lines, circular arcs, cubic Béziers).
// Straight and circular things stay exact lines and arcs. Everything else is cut at its corners and cusps and covered by
// cubic Hermite–Bézier pieces, split until the piece lies within `TOL` (0.1 µm) of the true formula everywhere it is checked.
import type { Kernel } from './kernel';

export type P2 = [number, number];
export type Seg = { k: 'L'; to: P2 } | { k: 'A'; mid: P2; to: P2 } | { k: 'B'; c1: P2; c2: P2; to: P2 } | { k: 'P'; ctrl: P2[]; to: P2 /* Bézier of any degree: ctrl = all control points after the start */ };
export interface Loop { start: P2; segs: Seg[] }
/** Largest allowed distance between a fitted piece and the formula it stands for (mm). */
export const TOL = 1e-4;

const v3 = (p: P2, z: number): [number, number, number] => [p[0], p[1], z];
/** Closed wire of a loop in the plane z. */
export function loopWire(K: Kernel, lp: Loop, z = 0) {
  const edges = []; let cur = lp.start;
  for (const s of lp.segs) {
    if (s.k === 'L') edges.push(K.makeLine(v3(cur, z), v3(s.to, z)));
    else if (s.k === 'A') edges.push(K.makeThreePointArc(v3(cur, z), v3(s.mid, z), v3(s.to, z)));
    else if (s.k === 'P') edges.push(K.makeBezierCurve([v3(cur, z), ...s.ctrl.map((q) => v3(q, z))]));
    else edges.push(K.makeBezierCurve([v3(cur, z), v3(s.c1, z), v3(s.c2, z), v3(s.to, z)]));
    cur = s.to;
  }
  return K.assembleWire(edges);
}

const bez = (p0: P2, c1: P2, c2: P2, p1: P2, u: number): P2 => {
  const a = (1 - u) ** 3, b = 3 * u * (1 - u) ** 2, c = 3 * u * u * (1 - u), d = u ** 3;
  return [a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0], a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1]];
};

/** Hermite–Bézier pieces for a parametric curve P(t), t in [t0, t1], split until within tol. */
export function hermiteSegs(P: (t: number) => P2, t0: number, t1: number, tol = TOL, depth = 0): Seg[] {
  const e = (t1 - t0) * 1e-4, a = P(t0), b = P(t1);
  const d = (t: number, dir: number): P2 => { const q = P(t + dir * e), r = P(t); return [(dir * (q[0] - r[0])) / e, (dir * (q[1] - r[1])) / e]; };
  const da = d(t0, 1), db = d(t1, -1), h = (t1 - t0) / 3;
  const c1: P2 = [a[0] + da[0] * h, a[1] + da[1] * h], c2: P2 = [b[0] - db[0] * h, b[1] - db[1] * h];
  let worst = 0;
  for (const u of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) { const q = bez(a, c1, c2, b, u), r = P(t0 + u * (t1 - t0)); worst = Math.max(worst, Math.hypot(q[0] - r[0], q[1] - r[1])); }
  if (worst <= tol || depth >= 14) return [{ k: 'B', c1, c2, to: b }];
  const tm = (t0 + t1) / 2;
  return [...hermiteSegs(P, t0, tm, tol, depth + 1), ...hermiteSegs(P, tm, t1, tol, depth + 1)];
}

/** Full circle as two exact half arcs. */
export function circleLoop(r: number): Loop {
  return { start: [r, 0], segs: [{ k: 'A', mid: [0, r], to: [-r, 0] }, { k: 'A', mid: [0, -r], to: [r, 0] }] };
}

/** A loop made only of straight lines, as its corner points (null when it has curves). */
export function polygonOf(lp: Loop): P2[] | null {
  const pts: P2[] = [lp.start];
  for (let i = 0; i < lp.segs.length; i++) { const s = lp.segs[i]; if (s.k !== 'L') return null; if (i < lp.segs.length - 1) pts.push(s.to); }
  return pts;
}
/** Exact mitred offset of a counter-clockwise polygon by d (d > 0 grows it): every edge moves along its normal and neighbours are intersected. */
export function offsetPolygon(p: P2[], d: number): P2[] {
  const n = p.length, out: P2[] = [];
  const line = (i: number) => { const a = p[i], b = p[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1; return { x: a[0] + (ey / l) * -d, y: a[1] + (-ex / l) * -d, dx: ex / l, dy: ey / l }; };
  // right-hand normal of a CCW edge points outward: (ey, -ex)/l; offset by +d along it
  const ln = (i: number) => { const a = p[i], b = p[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1; return { x: a[0] + (ey / l) * d, y: a[1] + (-ex / l) * d, dx: ex / l, dy: ey / l }; };
  void line;
  for (let i = 0; i < n; i++) {
    const A = ln((i + n - 1) % n), B = ln(i), det = A.dx * -B.dy - A.dy * -B.dx;
    if (Math.abs(det) < 1e-9) { out.push([B.x, B.y]); continue; }
    const t = ((B.x - A.x) * -B.dy - (B.y - A.y) * -B.dx) / det;
    out.push([A.x + A.dx * t, A.y + A.dy * t]);
  }
  return out;
}

// ── higher-degree Bézier fit: one smooth piece per stretch instead of dozens of cubics
const binom = (n: number, k: number) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
const bern = (n: number, i: number, u: number) => binom(n, i) * u ** i * (1 - u) ** (n - i);
/** Control points (n+1) of the degree-n Bézier that passes through P at n+1 Chebyshev nodes of [t0, t1]. */
export function interpBezier(P: (t: number) => P2, t0: number, t1: number, n: number): P2[] {
  const us = Array.from({ length: n + 1 }, (_, k) => 0.5 - 0.5 * Math.cos((Math.PI * (2 * k + 1)) / (2 * (n + 1))));
  const A = us.map((u) => Array.from({ length: n + 1 }, (_, i) => bern(n, i, u)));
  const bx = us.map((u) => P(t0 + u * (t1 - t0))[0]), by = us.map((u) => P(t0 + u * (t1 - t0))[1]);
  // end points are pinned exactly: solve for the free control points with P0 and Pn fixed
  const p0 = P(t0), pn = P(t1), m = n - 1;
  const M = us.map((u, r) => Array.from({ length: m }, (_, i) => A[r][i + 1])), rx = us.map((u, r) => bx[r] - A[r][0] * p0[0] - A[r][n] * pn[0]), ry = us.map((u, r) => by[r] - A[r][0] * p0[1] - A[r][n] * pn[1]);
  // least squares via normal equations (m ≤ 12, well enough conditioned for Bernstein at Chebyshev nodes)
  const N = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => M.reduce((a, row) => a + row[i] * row[j], 0)));
  const solve = (rhs: number[]) => {
    const a = N.map((row, i) => [...row, M.reduce((acc, r, k) => acc + r[i] * rhs[k], 0)]);
    for (let c = 0; c < m; c++) { let pv = c; for (let r = c + 1; r < m; r++) if (Math.abs(a[r][c]) > Math.abs(a[pv][c])) pv = r; [a[c], a[pv]] = [a[pv], a[c]]; for (let r = c + 1; r < m; r++) { const f = a[r][c] / a[c][c]; for (let q = c; q <= m; q++) a[r][q] -= f * a[c][q]; } }
    const x = new Array(m).fill(0); for (let r = m - 1; r >= 0; r--) { let v = a[r][m]; for (let q = r + 1; q < m; q++) v -= a[r][q] * x[q]; x[r] = v / a[r][r]; } return x;
  };
  const x = solve(rx), y = solve(ry);
  return [p0, ...x.map((v, i) => [v, y[i]] as P2), pn];
}
export function bezierPoint(ctrl: P2[], u: number): P2 {
  const n = ctrl.length - 1; let x = 0, y = 0;
  for (let i = 0; i <= n; i++) { const b = bern(n, i, u); x += b * ctrl[i][0]; y += b * ctrl[i][1]; }
  return [x, y];
}
/** One or a few degree-`deg` Bézier pieces for P over [t0, t1], split until within tol. */
export function bezierSegs(P: (t: number) => P2, t0: number, t1: number, tol = TOL, deg = 9, depth = 0): Seg[] {
  const ctrl = interpBezier(P, t0, t1, deg);
  let worst = 0;
  for (let k = 1; k < 48; k++) { const u = k / 48, q = bezierPoint(ctrl, u), r = P(t0 + u * (t1 - t0)); worst = Math.max(worst, Math.hypot(q[0] - r[0], q[1] - r[1])); }
  if (worst <= tol || depth >= 10) return [{ k: 'P', ctrl: ctrl.slice(1), to: ctrl[ctrl.length - 1] }];
  const tm = (t0 + t1) / 2;
  return [...bezierSegs(P, t0, tm, tol, deg, depth + 1), ...bezierSegs(P, tm, t1, tol, deg, depth + 1)];
}

/** Least-squares degree-n Bézier through points (chord-length parameter, end points fixed); null when the system is degenerate. */
export function fitBezierLS(pts: P2[], n: number): P2[] | null {
  const m = pts.length, u: number[] = [0];
  for (let i = 1; i < m; i++) u.push(u[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = u[m - 1]; if (L < 1e-12) return null;
  for (let i = 0; i < m; i++) u[i] /= L;
  const p0 = pts[0], pn = pts[m - 1], k = n - 1;
  const B = u.map((t) => Array.from({ length: k }, (_, i) => bern(n, i + 1, t)));
  const N = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => B.reduce((a, row) => a + row[i] * row[j], 0)));
  const solve = (c: 0 | 1) => {
    const rhs = u.map((t, r) => pts[r][c] - bern(n, 0, t) * p0[c] - bern(n, n, t) * pn[c]);
    const a = N.map((row, i) => [...row, B.reduce((acc, r, q) => acc + r[i] * rhs[q], 0)]);
    for (let col = 0; col < k; col++) {
      let pv = col; for (let r = col + 1; r < k; r++) if (Math.abs(a[r][col]) > Math.abs(a[pv][col])) pv = r;
      if (Math.abs(a[pv][col]) < 1e-14) return null;
      [a[col], a[pv]] = [a[pv], a[col]];
      for (let r = col + 1; r < k; r++) { const f = a[r][col] / a[col][col]; for (let q = col; q <= k; q++) a[r][q] -= f * a[col][q]; }
    }
    const x = new Array(k).fill(0); for (let r = k - 1; r >= 0; r--) { let v = a[r][k]; for (let q = r + 1; q < k; q++) v -= a[r][q] * x[q]; x[r] = v / a[r][r]; } return x;
  };
  const x = solve(0), y = solve(1); if (!x || !y) return null;
  return [p0, ...x.map((v, i) => [v, y[i]] as P2), pn];
}
