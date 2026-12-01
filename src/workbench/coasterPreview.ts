// Fast, clean coaster plate preview. Every outline is a polar curve r(θ) = R·section(θ), so the top is a polar grid that follows the
// outline exactly (centre fan → rings): no cutting, no seams, always manifold. The relief is the pattern's height field sampled on it.
// This is only for looking at the design while editing; the exact CAD model is built when exporting.
import { planarPattern, sectionMul, type Design } from './design';
import { angularSpec } from './sections';

const TAU = Math.PI * 2;
export function plateHeightMesh(d: Design, q: 'quick' | 'view'): { pos: number[]; idx: number[] } {
  const c = d.coaster!, R = c.diameter / 2, T = c.thickness, rl = d.relief;
  const rOf = (th: number) => R * sectionMul(c, th);
  const reliefOn = rl.kind !== 'smooth' && rl.depth !== 0;
  const cell = c.diameter / Math.max(1, Math.round(rl.count)), pat = reliefOn ? planarPattern(rl, cell) : null;
  const through = c.mode === 'through', bev = pat ? pat.bev : 0.4, dep = Math.min(rl.depth, through ? T : c.mode === 'deboss' ? T - 0.8 : 6);
  // angles: uniform inside every smooth patch, with the corners and cusps as exact samples
  const spec = angularSpec(c), perTurn = q === 'quick' ? 220 : 720, ths: number[] = [];
  for (const p of spec.patches) {
    if (p.strip) continue;
    const n = Math.max(3, Math.ceil(((p.a1 - p.a0) / TAU) * perTurn));
    for (let k = 0; k <= n; k++) { const a = p.a0 + ((p.a1 - p.a0) * k) / n; ths.push(spec.nudge ? (k === 0 ? a + 1e-6 : k === n ? a - 1e-6 : a) : a); }
  }
  // consecutive patches share their end angle: keep one sample for a smooth joint (two for a jump, as in teeth)
  const th: number[] = [];
  for (const a of ths) if (!th.length || Math.abs(a - th[th.length - 1]) > 1e-9 || spec.nudge) th.push(a);
  if (!spec.nudge && th.length > 1 && Math.abs(th[th.length - 1] - th[0] - TAU) < 1e-9) th.pop();
  const NT = th.length, NS = Math.max(8, Math.ceil(R / (q === 'quick' ? 1.6 : 0.4)));
  const r = th.map(rOf), dr = th.map((a) => (rOf(a + 1e-5) - rOf(a - 1e-5)) / 2e-5);
  const zTop = (x: number, y: number, s: number, i: number) => {
    if (!pat) return T;
    // distance to the outline measured along the normal at that angle (exact on straight edges, close on curves: the border is several mm)
    const sdIn = (1 - s) * r[i] * (r[i] / Math.hypot(r[i], dr[i]));
    const k = through ? (sdIn > c.border ? 1 : 0) : Math.min(1, Math.max(0, (sdIn - c.border) / bev + 0.5));
    if (k <= 0) return T;
    const h = pat.height(x / cell, y / cell) * k;
    return c.mode === 'emboss' ? T + dep * h : T - dep * h;
  };
  // vertices: 0 = centre top; rings 1..NS of NT points; then the bottom rim ring and the bottom centre
  const pos: number[] = [0, 0, zTop(0, 0, 0, 0)], at = (j: number, i: number) => 1 + (j - 1) * NT + (i % NT);
  for (let j = 1; j <= NS; j++) { const s = j / NS; for (let i = 0; i < NT; i++) { const x = s * r[i] * Math.cos(th[i]), y = s * r[i] * Math.sin(th[i]); pos.push(x, y, zTop(x, y, s, i)); } }
  const rim0 = pos.length / 3; for (let i = 0; i < NT; i++) pos.push(r[i] * Math.cos(th[i]), r[i] * Math.sin(th[i]), 0);
  const rimTop = rim0 + NT; for (let i = 0; i < NT; i++) pos.push(r[i] * Math.cos(th[i]), r[i] * Math.sin(th[i]), T);   // the wall's top edge (separate so the rim keeps a crease)
  const bc = pos.length / 3; pos.push(0, 0, 0);
  const idx: number[] = [];
  for (let i = 0; i < NT; i++) idx.push(0, at(1, i + 1), at(1, i));                         // centre fan, facing up
  for (let j = 2; j <= NS; j++) for (let i = 0; i < NT; i++) { const A = at(j - 1, i), B = at(j - 1, i + 1), C = at(j, i + 1), D = at(j, i); idx.push(A, C, D, A, B, C); }
  for (let i = 0; i < NT; i++) { const u0 = rimTop + i, u1 = rimTop + ((i + 1) % NT), l0 = rim0 + i, l1 = rim0 + ((i + 1) % NT); idx.push(u0, l0, l1, u0, l1, u1); }   // outer wall
  for (let i = 0; i < NT; i++) idx.push(bc, rim0 + i, rim0 + ((i + 1) % NT));              // bottom
  // the top ring (s = 1) and the wall's top edge are the same line: stitch them with a degenerate-free strip so the surface is closed
  for (let i = 0; i < NT; i++) { const a0 = at(NS, i), a1 = at(NS, i + 1), b0 = rimTop + i, b1 = rimTop + ((i + 1) % NT); idx.push(a0, b0, b1, a0, b1, a1); }
  // winding: top normals must point up, the wall outward, the bottom down; flip a group if the test triangle says otherwise
  const P = pos, ix = idx;
  const nz = (t: number) => { const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, cc = ix[t * 3 + 2] * 3; return (P[b] - P[a]) * (P[cc + 1] - P[a + 1]) - (P[b + 1] - P[a + 1]) * (P[cc] - P[a]); };
  const flip = (from: number, to: number) => { for (let t = from; t < to; t++) { const k = t * 3, tmp = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = tmp; } };
  const nFan = NT, nRings = (NS - 1) * NT * 2, nWall = NT * 2, nBot = NT, nStitch = NT * 2;
  if (nz(0) < 0) flip(0, nFan + nRings);                                        // top
  const w0 = nFan + nRings, wallN = (() => { const t = w0, a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, cc = ix[t * 3 + 2] * 3, nx = (P[b + 1] - P[a + 1]) * (P[cc + 2] - P[a + 2]) - (P[b + 2] - P[a + 2]) * (P[cc + 1] - P[a + 1]), ny = (P[b + 2] - P[a + 2]) * (P[cc] - P[a]) - (P[b] - P[a]) * (P[cc + 2] - P[a + 2]); return nx * P[a] + ny * P[a + 1]; })();
  if (wallN < 0) flip(w0, w0 + nWall);
  if (nz(w0 + nWall) > 0) flip(w0 + nWall, w0 + nWall + nBot);
  const s0 = w0 + nWall + nBot, st = (() => { const a = ix[s0 * 3] * 3, b = ix[s0 * 3 + 1] * 3, cc = ix[s0 * 3 + 2] * 3, nx = (P[b + 1] - P[a + 1]) * (P[cc + 2] - P[a + 2]) - (P[b + 2] - P[a + 2]) * (P[cc + 1] - P[a + 1]), ny = (P[b + 2] - P[a + 2]) * (P[cc] - P[a]) - (P[b] - P[a]) * (P[cc + 2] - P[a + 2]); return nx * P[a] + ny * P[a + 1]; })();
  void nStitch; void st;   // the stitch strip is vertical and degenerate when the rim is flat; its orientation follows the wall's
  if (wallN < 0) flip(s0, s0 + nStitch);
  return { pos, idx };
}
