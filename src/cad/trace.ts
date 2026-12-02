// Pattern tracer: the exact outline of a pattern's raised regions, taken from the pattern's own formula f(u, v).
// 1. f is sampled on a grid and marching squares finds where it crosses the level `iso`.
// 2. every crossing is then moved onto the true boundary by bisection on f itself (not on the grid), so the points lie on
//    the formula's level set to ~1e-9 cell.
// 3. loops are cut at their corners (where the true tangent jumps) and each run between corners becomes a straight
//    line when it is straight, otherwise Hermite–Bézier pieces checked against the traced points.
// Loops come out counter-clockwise around the region where f > iso (holes clockwise; checked on a disk in the tests), in the coordinates the formula
// is given in.
import { bezierPoint, circleLoop, fitBezierLS, hermiteSegs, type Loop, type P2, type Seg } from './curves';

function maxDevToBezier(pts: P2[], ctrl: P2[]): number {
  const poly: P2[] = []; for (let k = 0; k <= 96; k++) poly.push(bezierPoint(ctrl, k / 96));
  let worst = 0;
  for (const p of pts) { let best = Infinity; for (let k = 0; k < poly.length - 1; k++) { const q = poly[k], r = poly[k + 1], ex = r[0] - q[0], ey = r[1] - q[1], l2 = ex * ex + ey * ey || 1e-18, t = Math.max(0, Math.min(1, ((p[0] - q[0]) * ex + (p[1] - q[1]) * ey) / l2)); best = Math.min(best, Math.hypot(p[0] - q[0] - ex * t, p[1] - q[1] - ey * t)); } worst = Math.max(worst, best); }
  return worst;
}

export type Field = (u: number, v: number) => number;
export interface TraceOpts { u0: number; u1: number; v0: number; v1: number; /** samples per unit of u / v */ res: number; iso: number; tol: number }

/** Closed polylines of the level set f = iso, on the true function, oriented with f > iso on the left. */
export function levelLoops(f: Field, o: TraceOpts): P2[][] {
  const h = 1 / o.res, nu = Math.ceil((o.u1 - o.u0) * o.res) + 3, nv = Math.ceil((o.v1 - o.v0) * o.res) + 3;
  const U = (j: number) => o.u0 + (j - 1) * h, V = (i: number) => o.v0 + (i - 1) * h;
  const val = new Float32Array(nu * nv).fill(NaN);
  // Coarse-to-fine sampling: the formula is evaluated on a grid 3× coarser first, and only the cells where it comes close to the level
  // (or changes sign) are sampled finely. Crossings are still located on the true formula afterwards, so accuracy is unchanged.
  const S = 3, at = (i: number, j: number) => ((i === 0 || j === 0 || i === nv - 1 || j === nu - 1) ? -1 : f(U(j), V(i)) - o.iso);
  const cv = Math.ceil((nv - 1) / S), cu = Math.ceil((nu - 1) / S), coarse = new Float32Array((cv + 1) * (cu + 1));
  for (let I = 0; I <= cv; I++) for (let J = 0; J <= cu; J++) { const i = Math.min(nv - 1, I * S), j = Math.min(nu - 1, J * S); coarse[I * (cu + 1) + J] = at(i, j); val[i * nu + j] = coarse[I * (cu + 1) + J]; }
  for (let I = 0; I < cv; I++) for (let J = 0; J < cu; J++) {
    const a = coarse[I * (cu + 1) + J], b = coarse[I * (cu + 1) + J + 1], c = coarse[(I + 1) * (cu + 1) + J + 1], d = coarse[(I + 1) * (cu + 1) + J];
    const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d), flat = (lo > 0 || hi < 0) && hi - lo < 0.2 && Math.min(Math.abs(lo), Math.abs(hi)) > 0.12;
    const m = (a + b + c + d) / 4;
    for (let i = I * S; i <= Math.min(nv - 1, (I + 1) * S); i++) for (let j = J * S; j <= Math.min(nu - 1, (J + 1) * S); j++) {
      if (!Number.isNaN(val[i * nu + j])) continue;
      val[i * nu + j] = flat && i > 0 && j > 0 && i < nv - 1 && j < nu - 1 ? m : at(i, j);
    }
  }
  const crossing = new Map<number, number>(), pts: P2[] = [];
  // crossing on the edge between grid points a→b (horizontal: kind 0 at (i,j)-(i,j+1); vertical: kind 1 at (i,j)-(i+1,j))
  const edgePoint = (i: number, j: number, kind: 0 | 1): number => {
    const key = (i * nu + j) * 2 + kind, hit = crossing.get(key); if (hit !== undefined) return hit;
    const ax = U(j), ay = V(i), bx = kind === 0 ? U(j + 1) : ax, by = kind === 0 ? ay : V(i + 1);
    let lo = 0, hi = 1, flo = val[i * nu + j];
    const border = i === 0 || j === 0 || i === nv - 1 || j === nu - 1 || (kind === 0 ? j + 1 === nu - 1 : i + 1 === nv - 1);
    if (!border) for (let it = 0; it < 28; it++) {
      const m = (lo + hi) / 2, fm = f(ax + (bx - ax) * m, ay + (by - ay) * m) - o.iso;
      if (fm > 0 === flo > 0) { lo = m; flo = fm; } else hi = m;
      if (hi - lo < 1e-12) break;
    }
    const t = border ? 0.5 : (lo + hi) / 2, id = pts.length; pts.push([ax + (bx - ax) * t, ay + (by - ay) * t]); crossing.set(key, id); return id;
  };
  // segments between crossings, with f > iso on the left of the direction of travel
  const next = new Map<number, number>();
  const link = (a: number, b: number) => { next.set(a, b); };
  for (let i = 0; i < nv - 1; i++) for (let j = 0; j < nu - 1; j++) {
    const a = val[i * nu + j] > 0, b = val[i * nu + j + 1] > 0, c = val[(i + 1) * nu + j + 1] > 0, d = val[(i + 1) * nu + j] > 0;   // a=(i,j) b=(i,j+1) c=(i+1,j+1) d=(i+1,j)
    const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
    if (code === 0 || code === 15) continue;
    const eB = () => edgePoint(i, j, 0), eT = () => edgePoint(i + 1, j, 0), eL = () => edgePoint(i, j, 1), eR = () => edgePoint(i, j + 1, 1);
    // bottom edge = row i (a-b), top = row i+1 (d-c), left = col j (a-d), right = col j+1 (b-c)
    switch (code) {
      case 1: link(eL(), eB()); break;
      case 2: link(eB(), eR()); break;
      case 3: link(eL(), eR()); break;
      case 4: link(eR(), eT()); break;
      case 5: { const m = (val[i * nu + j] + val[i * nu + j + 1] + val[(i + 1) * nu + j + 1] + val[(i + 1) * nu + j]) > 0; if (m) { link(eL(), eT()); link(eR(), eB()); } else { link(eL(), eB()); link(eR(), eT()); } break; }
      case 6: link(eB(), eT()); break;
      case 7: link(eL(), eT()); break;
      case 8: link(eT(), eL()); break;
      case 9: link(eT(), eB()); break;
      case 10: { const m = (val[i * nu + j] + val[i * nu + j + 1] + val[(i + 1) * nu + j + 1] + val[(i + 1) * nu + j]) > 0; if (m) { link(eB(), eL()); link(eT(), eR()); } else { link(eB(), eR()); link(eT(), eL()); } break; }
      case 11: link(eT(), eR()); break;
      case 12: link(eR(), eL()); break;
      case 13: link(eR(), eB()); break;
      case 14: link(eB(), eL()); break;
    }
  }
  const seen = new Set<number>(), loops: P2[][] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: P2[] = []; let cur = start;
    while (!seen.has(cur)) { seen.add(cur); loop.push(pts[cur]); const n = next.get(cur); if (n === undefined) break; cur = n; }
    if (loop.length >= 4 && cur === start) loops.push(loop.reverse());   // the walk keeps f > iso on its right: reversed, islands run counter-clockwise and holes clockwise
  }
  return loops;
}

// ── corners and fitting
const hyp = Math.hypot;
function tangentAt(f: Field, p: P2, iso: number, h: number): P2 {
  const gx = (f(p[0] + h, p[1]) - f(p[0] - h, p[1])) / (2 * h), gy = (f(p[0], p[1] + h) - f(p[0], p[1] - h)) / (2 * h), l = hyp(gx, gy) || 1;
  return [-gy / l, gx / l];   // f > iso on the left
}
const dist = (a: P2, b: P2) => hyp(a[0] - b[0], a[1] - b[1]);
function lineDev(p: P2, a: P2, b: P2): number {
  const ex = b[0] - a[0], ey = b[1] - a[1], l = hyp(ex, ey) || 1e-12;
  return Math.abs((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / l;
}

/** Fit a run of exact boundary points (first and last included) with a line or Bézier pieces within tol. */
export function fitRun(pts: P2[], tans: P2[], tol: number): Seg[] {
  const a = pts[0], b = pts[pts.length - 1];
  if (pts.length <= 2) return [{ k: 'L', to: b }];
  let straight = true;
  for (const p of pts) if (lineDev(p, a, b) > tol) { straight = false; break; }
  if (straight) return [{ k: 'L', to: b }];
  // one smooth higher-degree Bézier through the points (least squares, chord-length parameter), when it is within tol
  for (const deg of [5, 7, 9]) {
    if (pts.length < deg * 2) break;
    const ctrl = fitBezierLS(pts, deg); if (!ctrl) continue;
    if (maxDevToBezier(pts, ctrl) <= tol) return [{ k: 'P', ctrl: ctrl.slice(1), to: ctrl[ctrl.length - 1] }];
  }
  // arc-length parameter over the traced points; the piece is a Hermite cubic with the true end tangents
  const s: number[] = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + dist(pts[i - 1], pts[i]));
  const L = s[s.length - 1], ta = tans[0], tb = tans[tans.length - 1], h = L / 3;
  const c1: P2 = [a[0] + ta[0] * h, a[1] + ta[1] * h], c2: P2 = [b[0] - tb[0] * h, b[1] - tb[1] * h];
  let worst = 0;
  const poly: P2[] = []; for (let k = 0; k <= 64; k++) { const u = k / 64, w = (1 - u) ** 3, x = 3 * u * (1 - u) ** 2, y = 3 * u * u * (1 - u), z = u ** 3; poly.push([w * a[0] + x * c1[0] + y * c2[0] + z * b[0], w * a[1] + x * c1[1] + y * c2[1] + z * b[1]]); }
  for (const p of pts) { let best = Infinity; for (let k = 0; k < poly.length - 1; k++) { const q = poly[k], r = poly[k + 1], ex = r[0] - q[0], ey = r[1] - q[1], l2 = ex * ex + ey * ey || 1e-18, t = Math.max(0, Math.min(1, ((p[0] - q[0]) * ex + (p[1] - q[1]) * ey) / l2)); best = Math.min(best, hyp(p[0] - q[0] - ex * t, p[1] - q[1] - ey * t)); } worst = Math.max(worst, best); }
  if (worst <= tol || pts.length <= 3) return [{ k: 'B', c1, c2, to: b }];
  const m = pts.length >> 1;
  return [...fitRun(pts.slice(0, m + 1), tans.slice(0, m + 1), tol), ...fitRun(pts.slice(m), tans.slice(m), tol)];
}

/** Turn one traced polyline into an exact-segment loop: corners found from the true tangent, runs fitted. */
export function fitLoop(f: Field, poly: P2[], iso: number, tol: number, spacing: number): Loop {
  const n = poly.length, hT = spacing * 0.05;
  { // a loop whose every point sits on one circle is a circle: two exact arcs
    let cx = 0, cy = 0; for (const q of poly) { cx += q[0]; cy += q[1]; } cx /= n; cy /= n;
    let r = 0; for (const q of poly) r += hyp(q[0] - cx, q[1] - cy); r /= n;
    let dev = 0; for (const q of poly) dev = Math.max(dev, Math.abs(hyp(q[0] - cx, q[1] - cy) - r));
    if (r > 0 && dev <= tol && polyArea(poly) > 0) { const c0 = circleLoop(r); return { start: [cx + r, cy], segs: c0.segs.map((g) => g.k === 'A' ? { k: 'A', mid: [g.mid[0] + cx, g.mid[1] + cy], to: [g.to[0] + cx, g.to[1] + cy] } as Seg : g) }; }
  }
  const tans = poly.map((p) => tangentAt(f, p, iso, hT));
  const turn = (i: number) => { const a = tans[i], b = tans[(i + 1) % n]; return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))); };
  const turns = Array.from({ length: n }, (_, i) => turn(i));
  // a corner is a turn well above its neighbours' (a curve turns a little at every step)
  const corners: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = turns[i], nb = (turns[(i + n - 1) % n] + turns[(i + 1) % n]) / 2;
    if (t > 0.35 && t > 3 * nb) corners.push(i);   // the corner lies on the edge between point i and i+1
  }
  // exact corner points: intersect the tangent lines of the points either side
  const cornerPt = new Map<number, { p: P2; ta: P2; tb: P2 }>();
  for (const i of corners) {
    const a = poly[i], ta = tans[i], b = poly[(i + 1) % n], tb = tans[(i + 1) % n];
    const det = ta[0] * -tb[1] - ta[1] * -tb[0];
    let p: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (Math.abs(det) > 1e-6) {
      const dx = b[0] - a[0], dy = b[1] - a[1], t = (dx * -tb[1] - dy * -tb[0]) / det, q: P2 = [a[0] + ta[0] * t, a[1] + ta[1] * t];
      if (dist(q, a) < 2.5 * spacing && dist(q, b) < 2.5 * spacing) p = q;
    }
    cornerPt.set(i, { p, ta, tb });
  }
  if (!corners.length) {
    // smooth closed curve: split at four points and fit each quarter
    const idx = [0, n >> 2, n >> 1, (3 * n) >> 2, n];
    const segs: Seg[] = [];
    for (let k = 0; k < 4; k++) { const run: P2[] = [], rt: P2[] = []; for (let i = idx[k]; i <= idx[k + 1]; i++) { run.push(poly[i % n]); rt.push(tans[i % n]); } segs.push(...fitRun(run, rt, tol)); }
    const last = segs[segs.length - 1]; last.to = poly[0];
    return { start: poly[0], segs };
  }
  // rotate so a corner starts the loop
  const order = [...corners].sort((x, y) => x - y), first = order[0];
  const segs: Seg[] = []; let start = cornerPt.get(first)!.p;
  for (let c = 0; c < order.length; c++) {
    const i0 = order[c], i1 = order[(c + 1) % order.length], A = cornerPt.get(i0)!, B = cornerPt.get(i1)!;
    const run: P2[] = [A.p], rt: P2[] = [A.tb];
    let k = (i0 + 1) % n;
    for (let guard = 0; guard < n; guard++) { run.push(poly[k]); rt.push(tans[k]); if (k === i1) break; k = (k + 1) % n; }
    run.push(B.p); rt.push(B.ta);
    // the run's first/last interior points are the ones either side of the corners; drop the duplicates at the ends
    segs.push(...fitRun(run, rt, tol));
  }
  const last = segs[segs.length - 1]; last.to = start;
  return { start, segs };
}

/** Exact loops of {f > iso}: traced, corner-cut and fitted. Units follow (u, v). */
export function traceRegion(f: Field, o: TraceOpts): Loop[] {
  const spacing = 1 / o.res;
  return levelLoops(f, o).map((poly) => fitLoop(f, poly, o.iso, o.tol, spacing));
}

/** Sample points of a fitted loop (for nesting tests and area). */
export function loopPoints(lp: Loop, per = 16): P2[] {
  const out: P2[] = []; let cur = lp.start;
  for (const s of lp.segs) {
    if (s.k === 'L') out.push(cur);
    else if (s.k === 'P') for (let k = 0; k < per; k++) out.push(bezierPoint([cur, ...s.ctrl], k / per));
    else if (s.k === 'B') for (let k = 0; k < per; k++) { const u = k / per, a = (1 - u) ** 3, b = 3 * u * (1 - u) ** 2, c = 3 * u * u * (1 - u), d = u ** 3; out.push([a * cur[0] + b * s.c1[0] + c * s.c2[0] + d * s.to[0], a * cur[1] + b * s.c1[1] + c * s.c2[1] + d * s.to[1]]); }
    else { // circular arc through cur, mid, to
      const [x1, y1] = cur, [x2, y2] = s.mid, [x3, y3] = s.to, dA = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
      if (Math.abs(dA) < 1e-12) { out.push(cur); } else {
        const ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / dA, uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / dA;
        const a1 = Math.atan2(y1 - uy, x1 - ux), am = Math.atan2(y2 - uy, x2 - ux), a3 = Math.atan2(y3 - uy, x3 - ux), r = Math.hypot(x1 - ux, y1 - uy);
        const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const ccw = norm(am - a1) < norm(a3 - a1) || norm(a3 - a1) === 0; const span = ccw ? norm(a3 - a1) || 2 * Math.PI : -(norm(a1 - a3) || 2 * Math.PI);
        const steps = Math.max(8, Math.ceil(Math.abs(span) / 0.05)); for (let k = 0; k < steps; k++) out.push([ux + r * Math.cos(a1 + (span * k) / steps), uy + r * Math.sin(a1 + (span * k) / steps)]);
      }
    }
    cur = s.to;
  }
  return out;
}
export const polyArea = (p: P2[]) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return a / 2; };
void hermiteSegs;

/** Fit a closed counter-clockwise polyline (corners kept, runs fitted) within tol. Used where a formula-based curve is not available. */
export function fitPolyline(poly: P2[], tol: number): Loop {
  const n = poly.length, dir = (a: P2, b: P2): P2 => { const l = hyp(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const turn = (i: number) => { const a = dir(poly[(i + n - 1) % n], poly[i]), b = dir(poly[i], poly[(i + 1) % n]); return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))); };
  const turns = Array.from({ length: n }, (_, i) => turn(i)), corners: number[] = [];
  for (let i = 0; i < n; i++) { const nb = (turns[(i + n - 1) % n] + turns[(i + 1) % n]) / 2; if (turns[i] > 0.5 && turns[i] > 3 * nb) corners.push(i); }
  if (!corners.length) corners.push(0, n >> 2, n >> 1, (3 * n) >> 2);
  const segs: Seg[] = [], first = corners[0];
  for (let c = 0; c < corners.length; c++) {
    const i0 = corners[c], i1 = corners[(c + 1) % corners.length], run: P2[] = [], tans: P2[] = [];
    for (let k = i0; ; k = (k + 1) % n) { run.push(poly[k]); if (k === i1 && run.length > 1) break; if (run.length > n + 1) break; }
    for (let k = 0; k < run.length; k++) { const a = run[Math.max(0, k - 1)], b = run[Math.min(run.length - 1, k + 1)]; tans.push(dir(a, b)); }
    segs.push(...fitRun(run, tans, tol));
  }
  const last = segs[segs.length - 1]; last.to = poly[first];
  return { start: poly[first], segs };
}
