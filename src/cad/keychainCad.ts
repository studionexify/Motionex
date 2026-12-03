// Keychains as exact CAD solids, built in the OpenCascade kernel from the same parameters as the preview:
//  • plate: the shape's exact outline (lines and arcs; curved library shapes as fitted Bézier runs, corners kept), extruded
//  • tab and ring hole: circles fused and cut; border: the plate outline offset inward by the border width (exact offset curves)
//  • artwork: the text glyphs' / SVG's own curves, raised, engraved or cut through, clipped to the plate
import type { Design } from '../workbench/design';
import { keychainShape, keychainSpec } from '../workbench/keychain';
import type { Kernel } from './kernel';
import { circleLoop, loopWire, offsetPolygon, type Loop, type P2 } from './curves';
import { offsetLoop } from './offset';
import { levelLoops, loopPoints, polyArea } from './trace';
import { polySd } from '../workbench/keyshapes';
import { asSolid, isValidShape, repairShape } from './coasterCad';
import { progress } from './progress';

type Shape = ReturnType<Kernel['makeBaseBox']>;
export interface KeyReport { supported: boolean; reason?: string; ms: number }

const mapLoop = (lp: Loop, f: (p: P2) => P2): Loop => ({ start: f(lp.start), segs: lp.segs.map((s) => s.k === 'L' ? { k: 'L', to: f(s.to) } : s.k === 'A' ? { k: 'A', mid: f(s.mid), to: f(s.to) } : s.k === 'B' ? { k: 'B', c1: f(s.c1), c2: f(s.c2), to: f(s.to) } : { k: 'P', ctrl: s.ctrl.map(f), to: f(s.to) }) });
const shift = (lp: Loop, dx: number, dy: number) => mapLoop(lp, (p) => [p[0] + dx, p[1] + dy]);
const polyLoop = (pts: P2[]): Loop => ({ start: pts[0], segs: [...pts.slice(1), pts[0]].map((to) => ({ k: 'L' as const, to })) });
/** Rounded rectangle centred at the origin, counter-clockwise, as lines and quarter arcs. */
function roundRect(hw: number, hh: number, r: number): Loop {
  if (r <= 1e-6) return polyLoop([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]);
  const k = r * (1 - Math.SQRT1_2), segs: Loop['segs'] = [], start: P2 = [-hw + r, -hh];
  const corner = (a: P2, mid: P2, b: P2) => { if (Math.hypot(a[0] - (segs.length ? (segs[segs.length - 1].to as P2)[0] : start[0]), a[1] - (segs.length ? (segs[segs.length - 1].to as P2)[1] : start[1])) > 1e-9) segs.push({ k: 'L', to: a }); segs.push({ k: 'A', mid, to: b }); };
  corner([hw - r, -hh], [hw - k, -hh + k], [hw, -hh + r]);
  corner([hw, hh - r], [hw - k, hh - k], [hw - r, hh]);
  corner([-hw + r, hh], [-hw + k, hh - k], [-hw, hh - r]);
  corner([-hw, -hh + r], [-hw + k, -hh + k], start);
  return { start, segs };
}
/** Douglas–Peucker on a closed polyline (tolerance in mm). */
function dp(p: P2[], tol: number): P2[] {
  const keep = new Uint8Array(p.length); keep[0] = 1; let far = 0, fd = 0; for (let i = 1; i < p.length; i++) { const d = Math.hypot(p[i][0] - p[0][0], p[i][1] - p[0][1]); if (d > fd) { fd = d; far = i; } } keep[far] = 1;
  const rec = (a: number, b: number) => { let m = -1, md = tol; const [ax, ay] = p[a], q = p[b % p.length], bx = q[0] - ax, by = q[1] - ay, l = Math.hypot(bx, by) || 1; for (let i = a + 1; i < b; i++) { const d = Math.abs((p[i][0] - ax) * by - (p[i][1] - ay) * bx) / l; if (d > md) { md = d; m = i; } } if (m >= 0) { keep[m] = 1; rec(a, m); rec(m, b); } };
  rec(0, far); rec(far, p.length);
  return p.filter((_, i) => keep[i]);
}
/** Regions of nested loops: every counter-clockwise loop an outer boundary, clockwise loops inside it holes. */
function regions(loops: Loop[]) {
  const inside = (p: P2, poly: P2[]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1]) && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c; return c; };
  const info = loops.map((lp) => { const pts = loopPoints(lp, 8); return { lp, pts, area: polyArea(pts) }; });
  const out = info.filter((i) => i.area > 0).map((o) => ({ outer: o.lp, op: o.pts, a: o.area, holes: [] as Loop[] }));
  for (const h of info.filter((i) => i.area <= 0)) out.filter((o) => inside(h.pts[0], o.op)).sort((x, y) => x.a - y.a)[0]?.holes.push(h.lp);
  return out;
}

/** Why this keychain cannot be built as exact CAD, or null. */
export function keychainCadReason(d: Design): string | null {
  const k = keychainSpec(d.keychain!);
  if (k.backing === 'outline' && k.map) return 'the “Outline” plate follows a picture’s pixels: pick a plate shape for an exact CAD model';
  if (k.map && !k.vec) return 'a bitmap picture has no exact outline: use text or an SVG drawing';
  if (k.vec && k.invert) return 'inverted artwork is preview-only';
  if (d.relief.kind !== 'smooth' && d.relief.depth !== 0) return 'surface patterns on keychains are preview-only for now';
  return null;
}

/** The plate's backing outline (no tab) in mm, and the same outline pulled in by `inset` (the border's inner edge). */
function backingLoop(s: ReturnType<typeof keychainShape>, inset = 0): Loop {
  if (s.shape === 'circle') return circleLoop(s.hw - inset);
  if (!s.outline) return roundRect(s.hw - inset, s.hh - inset, Math.max(0, s.rc - inset));
  // the same polygon the preview cuts (its corners rounded by `round`): exact lines, rounded corners as true arcs
  const P = s.outline.poly, n = P.length / 2, pts: P2[] = Array.from({ length: n }, (_, i) => [P[i * 2], P[i * 2 + 1]]), r = s.outline.round - inset;
  if (Math.abs(r) < 1e-6) return polyLoop(pts);
  if (n <= 40 && s.outline.drawn) return r > 0 ? offsetLoop(polyLoop(pts), r) : polyLoop(offsetPolygon(pts, r));   // a true polygon: exact arcs / mitred lines
  // a sampled curve: offsetting hundreds of short edges is fragile, so the offset is traced from the outline's exact distance field
  const half = Math.max(s.hw, s.hh) + Math.abs(r) + 2, field = (x: number, y: number) => r - polySd(P, x, y);
  let best: P2[] = [], ba = 0;
  for (const lp of levelLoops(field, { u0: -half, u1: half, v0: -half, v1: half, res: 8, iso: 0, tol: 1e-4 })) { const a = Math.abs(polyArea(lp)); if (a > ba) { ba = a; best = lp; } }
  if (polyArea(best) < 0) best = best.slice().reverse();
  return polyLoop(dp(best, 0.01));
}

export function buildKeychain(K: Kernel, d: Design): { solid: Shape; report: KeyReport } {
  const t0 = performance.now(), why = keychainCadReason(d);
  if (why) return { solid: K.makeBaseBox(1, 1, 1) as Shape, report: { supported: false, reason: why, ms: 0 } };
  progress('Building the keychain', 0);
  const k = keychainSpec(d.keychain!), s = keychainShape(k), T = k.base, bw = k.border > 0 ? k.border : 0, bh = k.borderH;
  const prism = (lp: Loop, z0: number, h: number, holes: Loop[] = []) => K.basicFaceExtrusion(K.makeFace(loopWire(K, lp, z0), holes.map((x) => loopWire(K, x, z0))), new K.Vector([0, 0, h])) as Shape;
  const back = backingLoop(s), tabC = s.tab && s.hole ? shift(circleLoop(s.rt), s.hole.x, s.hole.y) : null;
  const plateSolid = (z0: number, h: number) => { let p = prism(back, z0, h); if (tabC) p = p.fuse(prism(tabC, z0, h)) as Shape; return p; };
  const top = T + Math.max(bw ? bh : 0, k.mode === 'raised' ? k.relief : 0) + 2;
  let body = plateSolid(0, T);
  // border: the plate at rim height, less the outline pulled in by the border width (the tab's ring likewise)
  if (bw) {
    let rim = plateSolid(T, bh);
    rim = rim.cut(prism(backingLoop(s, bw), T - 0.5, bh + 1)) as Shape;
    if (tabC) rim = rim.cut(prism(shift(circleLoop(Math.max(0.1, s.rt - bw)), s.hole!.x, s.hole!.y), T - 0.5, bh + 1)) as Shape;
    body = body.fuse(rim) as Shape;
  }
  // artwork: unit loops → mm (centred, width W, height Ha), clipped to the plate
  if (k.vec && (k.mode === 'cut' || k.relief > 0)) {
    const W = s.W, Ha = W / k.vec.aspect, mm = (lp: Loop) => mapLoop(lp, (p) => [(p[0] - 0.5) * W, (p[1] - 0.5) * Ha]);
    const regs = regions(k.vec.loops.map(mm)), depth = Math.min(k.relief, T - 0.4);
    const [z0, h] = k.mode === 'raised' ? [T - 0.01, k.relief + 0.01] : k.mode === 'engraved' ? [T - depth, top] : [-1, top + 1];
    let art: Shape | null = null;
    for (const r of regs) { const p = prism(r.outer, z0, h, r.holes); art = art ? art.fuse(p) as Shape : p; }
    if (art) {
      if (k.mode === 'raised') body = body.fuse(art.intersect(plateSolid(T - 0.02, k.relief + 0.04)) as Shape) as Shape;
      else body = body.cut(art) as Shape;
    }
  }
  if (s.hole) body = body.cut(prism(shift(circleLoop(s.hole.d / 2), s.hole.x, s.hole.y), -1, top + 2)) as Shape;
  let solid = asSolid(K, body);
  if (!isValidShape(K, solid)) solid = repairShape(K, solid) ?? solid;
  return { solid, report: { supported: true, ms: performance.now() - t0 } };
}
