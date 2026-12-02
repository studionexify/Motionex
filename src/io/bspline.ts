// B-spline maths for the Modeller's CAD output: clamped cubic interpolation of curves and tensor-product
// surfaces through exact sample points, and evaluation (used to measure how far a fitted face is from the
// design's own function). Parameters are uniform in the sample index; knots by de Boor's averaging.

export interface BSplineCurve { degree: number; ctrl: Float64Array /* x,y,z per point */; knots: number[] /* full clamped vector */ }
/** Tensor surface: ctrl[(iu * nv + iv) * 3]. u runs along the first index. */
export interface BSplineSurface { du: number; dv: number; nu: number; nv: number; ctrl: Float64Array; ku: number[]; kv: number[] }

/** Clamped knot vector for n samples at uniform parameters 0..1 and the given degree. */
export function interpKnots(n: number, p: number): number[] {
  const k: number[] = [];
  for (let i = 0; i <= p; i++) k.push(0);
  for (let j = 1; j <= n - p - 1; j++) { let s = 0; for (let i = j; i < j + p; i++) s += i / (n - 1); k.push(s / p); }
  for (let i = 0; i <= p; i++) k.push(1);
  return k;
}

/** Index of the knot span containing t. */
function span(n: number, p: number, t: number, k: number[]): number {
  if (t >= k[n]) return n - 1;
  if (t <= k[p]) return p;
  let lo = p, hi = n;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t < k[mid]) hi = mid; else lo = mid; }
  return lo;
}
/** The p+1 non-zero basis functions at t (Cox–de Boor), written into `out`. */
function basis(s: number, t: number, p: number, k: number[], out: Float64Array) {
  const left = new Float64Array(p + 1), right = new Float64Array(p + 1);
  out[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - k[s + 1 - j]; right[j] = k[s + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const tmp = out[r] / (right[r + 1] + left[j - r]);
      out[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp;
    }
    out[j] = saved;
  }
}

/** Solve the interpolation system for `m` right-hand sides stored interleaved (rhs[i*m + c]); returns control values the same way. */
function solveInterp(n: number, p: number, knots: number[], rhs: Float64Array, m: number): Float64Array {
  if (p === 1 || n <= 2) return Float64Array.from(rhs);
  // banded matrix A[i][j] = N_j(t_i), width p on each side; totally positive, so elimination without pivoting is stable
  const bw = p, W = 2 * bw + 1, A = new Float64Array(n * W), b = Float64Array.from(rhs);
  const N = new Float64Array(p + 1);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), s = span(n, p, t, knots); basis(s, t, p, knots, N);
    for (let r = 0; r <= p; r++) { const j = s - p + r; A[i * W + (j - i + bw)] = N[r]; }
  }
  for (let c = 0; c < n; c++) {
    const piv = A[c * W + bw];
    for (let r = c + 1; r <= Math.min(n - 1, c + bw); r++) {
      const f = A[r * W + (c - r + bw)] / piv; if (f === 0) continue;
      for (let q = c; q <= Math.min(n - 1, c + bw); q++) A[r * W + (q - r + bw)] -= f * A[c * W + (q - c + bw)];
      for (let q = 0; q < m; q++) b[r * m + q] -= f * b[c * m + q];
    }
  }
  const x = new Float64Array(n * m);
  for (let r = n - 1; r >= 0; r--) {
    for (let q = 0; q < m; q++) {
      let s = b[r * m + q];
      for (let j = r + 1; j <= Math.min(n - 1, r + bw); j++) s -= A[r * W + (j - r + bw)] * x[j * m + q];
      x[r * m + q] = s / A[r * W + bw];
    }
  }
  return x;
}

export const degreeFor = (n: number) => Math.min(3, n - 1);

/** Interpolating curve through points (x,y,z each), uniform parameters. */
export function fitCurve(pts: Float64Array): BSplineCurve {
  const n = pts.length / 3, p = degreeFor(n), knots = interpKnots(n, p);
  return { degree: p, ctrl: solveInterp(n, p, knots, pts, 3), knots };
}

/** Interpolating surface through a grid pts[(iu*nv+iv)*3]. */
export function fitSurface(pts: Float64Array, nu: number, nv: number): BSplineSurface {
  const du = degreeFor(nu), dv = degreeFor(nv), ku = interpKnots(nu, du), kv = interpKnots(nv, dv);
  // along v for every u line, then along u for every v line
  const tmp = new Float64Array(nu * nv * 3);
  for (let iu = 0; iu < nu; iu++) tmp.set(solveInterp(nv, dv, kv, pts.subarray(iu * nv * 3, (iu + 1) * nv * 3), 3), iu * nv * 3);
  const out = new Float64Array(nu * nv * 3), col = new Float64Array(nu * 3);
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu < nu; iu++) { const s = (iu * nv + iv) * 3; col[iu * 3] = tmp[s]; col[iu * 3 + 1] = tmp[s + 1]; col[iu * 3 + 2] = tmp[s + 2]; }
    const r = solveInterp(nu, du, ku, col, 3);
    for (let iu = 0; iu < nu; iu++) { const s = (iu * nv + iv) * 3; out[s] = r[iu * 3]; out[s + 1] = r[iu * 3 + 1]; out[s + 2] = r[iu * 3 + 2]; }
  }
  return { du, dv, nu, nv, ctrl: out, ku, kv };
}

/** Point on the surface at (u, v) in [0,1]². */
export function evalSurface(s: BSplineSurface, u: number, v: number, out: number[] = [0, 0, 0]): number[] {
  const su = span(s.nu, s.du, u, s.ku), sv = span(s.nv, s.dv, v, s.kv);
  const Nu = new Float64Array(s.du + 1), Nv = new Float64Array(s.dv + 1);
  basis(su, u, s.du, s.ku, Nu); basis(sv, v, s.dv, s.kv, Nv);
  let x = 0, y = 0, z = 0;
  for (let a = 0; a <= s.du; a++) for (let b = 0; b <= s.dv; b++) {
    const w = Nu[a] * Nv[b], k = ((su - s.du + a) * s.nv + (sv - s.dv + b)) * 3;
    x += w * s.ctrl[k]; y += w * s.ctrl[k + 1]; z += w * s.ctrl[k + 2];
  }
  out[0] = x; out[1] = y; out[2] = z; return out;
}

/** Boundary curves of a surface (control rows are exact isocurves of a clamped surface). */
export function boundary(s: BSplineSurface, side: 'v0' | 'v1' | 'u0' | 'u1'): BSplineCurve {
  const { nu, nv } = s;
  if (side === 'v0' || side === 'v1') {
    const iv = side === 'v0' ? 0 : nv - 1, c = new Float64Array(nu * 3);
    for (let iu = 0; iu < nu; iu++) c.set(s.ctrl.subarray((iu * nv + iv) * 3, (iu * nv + iv) * 3 + 3), iu * 3);
    return { degree: s.du, ctrl: c, knots: s.ku };
  }
  const iu = side === 'u0' ? 0 : nu - 1;
  return { degree: s.dv, ctrl: Float64Array.from(s.ctrl.subarray(iu * nv * 3, (iu + 1) * nv * 3)), knots: s.kv };
}

/** Knots as STEP wants them: distinct values with multiplicities. */
export function knotsToMult(k: number[]): { knots: number[]; mults: number[] } {
  const knots: number[] = [], mults: number[] = [];
  for (const v of k) { if (knots.length && Math.abs(v - knots[knots.length - 1]) < 1e-12) mults[mults.length - 1]++; else { knots.push(v); mults.push(1); } }
  return { knots, mults };
}
