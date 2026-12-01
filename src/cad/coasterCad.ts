// Coaster plates and case as exact CAD solids, built in the OpenCascade kernel.
//  • outline: exact arcs/lines, or curve pieces within 0.1 µm of the section formula (outline.ts)
//  • relief: the pattern's own formula is traced to exact loops (trace.ts); the walls are ruled bevels between the
//    region offset outward and inward by half the bevel width; the pockets/bosses are cut/fused as solids
//  • the case: outline offsets, floor, wall, and a parallel-sided finger notch with rounded top corners
import type { Design } from '../workbench/design';
import { planarPattern } from '../workbench/design';
import { caseHeight } from '../workbench/coaster';
import { PATTERNS } from '../workbench/reliefs';
import type { Kernel } from './kernel';
import { loopWire, offsetPolygon, polygonOf, type Loop, type P2 } from './curves';
import { offsetLoopOf, outlineLoop } from './outline';
import { offsetLoop } from './offset';
import { loopPoints, polyArea, traceRegion } from './trace';

type Shape = ReturnType<Kernel['makeBaseBox']>;
export interface PlateReport { levels: number; loops: number; supported: boolean; reason?: string; ms: number; notes?: string[]; laps?: Record<string, number> }

const scaleLoop = (lp: Loop, s: number): Loop => ({ start: [lp.start[0] * s, lp.start[1] * s], segs: lp.segs.map((g) => g.k === 'L' ? { k: 'L', to: [g.to[0] * s, g.to[1] * s] } : g.k === 'A' ? { k: 'A', mid: [g.mid[0] * s, g.mid[1] * s], to: [g.to[0] * s, g.to[1] * s] } : g.k === 'P' ? { k: 'P', ctrl: g.ctrl.map((q) => [q[0] * s, q[1] * s] as P2), to: [g.to[0] * s, g.to[1] * s] } : { k: 'B', c1: [g.c1[0] * s, g.c1[1] * s], c2: [g.c2[0] * s, g.c2[1] * s], to: [g.to[0] * s, g.to[1] * s] }) });
const inside = (p: P2, poly: P2[]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1]) && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c; return c; };

/** Group loops into regions: every counter-clockwise loop is an outer boundary, clockwise loops inside it are holes. */
function regions(loops: Loop[]): { outer: Loop; holes: Loop[] }[] {
  const info = loops.map((lp) => { const pts = loopPoints(lp, 6); return { lp, pts, area: polyArea(pts) }; });
  const outers = info.filter((i) => i.area > 0), holes = info.filter((i) => i.area <= 0);
  const out = outers.map((o) => ({ outer: o.lp, op: o.pts, a: o.area, holes: [] as Loop[] }));
  for (const h of holes) { const host = out.filter((o) => inside(h.pts[0], o.op)).sort((x, y) => x.a - y.a)[0]; host?.holes.push(h.lp); }
  return out.map(({ outer, holes: hs }) => ({ outer, holes: hs }));
}

/** Solid between polygon a at height za and polygon b at height zb (same corner count, edges pairwise parallel): planar faces only. */
function prismoid(K: Kernel, a: P2[], za: number, b: P2[], zb: number): Shape {
  const v = (p: P2, z: number): [number, number, number] => [p[0], p[1], z], faces = [];
  const poly = (pts: [number, number, number][]) => K.makePolygon(pts);
  faces.push(poly(a.map((p) => v(p, za)).reverse()), poly(b.map((p) => v(p, zb))));
  for (let i = 0; i < a.length; i++) { const j = (i + 1) % a.length; faces.push(poly([v(a[i], za), v(a[j], za), v(b[j], zb), v(b[i], zb)])); }
  return K.makeSolid([K.weldShellsAndFaces(faces)] as never) as Shape;
}

/** Centre and radius when the loop is a circle (two exact half arcs). */
function circleOf(lp: Loop): { c: P2; r: number } | null {
  if (lp.segs.length !== 2 || lp.segs[0].k !== 'A' || lp.segs[1].k !== 'A') return null;
  const a = lp.start, b = lp.segs[0].to;
  return { c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], r: Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 };
}
/** Cone (or cylinder) between radius ra at za and rb at zb around the vertical axis through c: a revolved profile, exact conical faces. */
function coneSolid(K: Kernel, c: P2, ra: number, za: number, rb: number, zb: number): Shape {
  const pts: [number, number, number][] = [[c[0], c[1], za], [c[0] + ra, c[1], za], [c[0] + rb, c[1], zb], [c[0], c[1], zb]];
  return (K as any).revolution(K.makePolygon(pts), [c[0], c[1], 0], [0, 0, 1], 360) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The plate (origin at its centre, z from 0 up), or null with a reason when the pattern has no exact outline form yet. */
export function buildPlate(K: Kernel, d: Design): { solid: Shape; report: PlateReport } {
  const t0 = performance.now(), c = d.coaster!, rl = d.relief, T = c.thickness;
  const outline = outlineLoop(c);
  let body: Shape = K.basicFaceExtrusion(K.makeFace(loopWire(K, outline, 0)), new K.Vector([0, 0, T])) as Shape;
  const report: PlateReport = { levels: 0, loops: 0, supported: true, ms: 0, laps: {} };
  let lastT = performance.now(); const lap = (k: string) => { const n = performance.now(); report.laps![k] = Math.round(n - lastT); lastT = n; (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`LAP ${k} ${report.laps![k]}`); };
  const reliefOn = rl.kind !== 'smooth' && rl.depth !== 0;
  if (!reliefOn) { report.ms = performance.now() - t0; return { solid: body, report }; }
  const cell = c.diameter / Math.max(1, Math.round(rl.count)), pat = planarPattern(rl, cell), g = pat.geo, p = rl.kind === 'image' ? null : PATTERNS.find((x) => x.id === rl.kind);
  const unsupported = (reason: string) => { report.supported = false; report.reason = reason; report.ms = performance.now() - t0; return { solid: body, report }; };
  const vec = rl.kind === 'image' ? rl.vec : undefined;
  if (vec && rl.invert) return unsupported('inverted imported drawing');
  if (rl.kind === 'image' && !vec) return unsupported('a bitmap picture has no exact outline: import an SVG or DXF drawing');
  if (!vec && (!g || !g.sharp || g.hybrid || !p)) return unsupported(!g ? 'smooth relief (fitted surface, later phase)' : 'hybrid shading (fitted surface, later phase)');
  const base = vec || !g ? 0 : g.base < 0.06 ? 0 : g.base;   // base is a histogram-bucket centre: ~0 means flat
  if (base > 0 && c.mode === 'through') return unsupported('stepped pattern cut through');
  const through = c.mode === 'through', bev = pat.bev, dep = Math.min(rl.depth, through ? T : c.mode === 'deboss' ? T - 0.8 : 6);
  const R = c.diameter / 2 * 1.04, win = R / cell + 0.7, seed = pat.seed ?? 1, invert = !!rl.invert;
  const sh = rl.sharp ?? 1;
  const field = (u: number, v: number) => { const raw = p!.fn(u, v, seed), f = sh !== 1 ? Math.max(0, Math.min(1, raw)) ** sh : raw; return invert ? -f : f; };
  const res = Math.max(24, Math.min(80, Math.ceil(cell / 0.3)));
  const tools: { solid: Shape; pts: P2[] }[] = [];
  const mm = (lp: Loop) => scaleLoop(lp, cell);
  // where the relief regions come from: the traced formula levels of a library pattern, or the tiles of an imported drawing (exact curves, no tracing)
  const shift = (lp: Loop, dx: number, dy: number): Loop => ({ start: [lp.start[0] + dx, lp.start[1] + dy], segs: lp.segs.map((q) => q.k === 'L' ? { k: 'L', to: [q.to[0] + dx, q.to[1] + dy] } : q.k === 'A' ? { k: 'A', mid: [q.mid[0] + dx, q.mid[1] + dy], to: [q.to[0] + dx, q.to[1] + dy] } : q.k === 'B' ? { k: 'B', c1: [q.c1[0] + dx, q.c1[1] + dy], c2: [q.c2[0] + dx, q.c2[1] + dy], to: [q.to[0] + dx, q.to[1] + dy] } : { k: 'P', ctrl: q.ctrl.map((z) => [z[0] + dx, z[1] + dy] as P2), to: [q.to[0] + dx, q.to[1] + dy] }) });
  const levelDefs: { step: number; loops: () => Loop[] }[] = vec
    ? [{ step: 1, loops: () => { const n = Math.ceil(win), out: Loop[] = []; for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) { if (Math.hypot((i + 0.5) * cell, (j + 0.5) * cell) > c.diameter / 2 * 1.04 + cell * 0.8) continue; for (const lp of vec.loops) out.push(shift(lp, i, j)); } return out; } }]
    : g!.levels.map((lv) => ({ step: lv.step, loops: () => traceRegion(field, { u0: -win, u1: win, v0: -win, v1: win, res, iso: invert ? -(lv.iso ?? 0.5) : (lv.iso ?? 0.5), tol: 1e-4 / cell }) }));
  // stepped patterns: the whole relief area first sits at the base level, then every level rises (or sinks) from the one below
  let hBefore = base;
  const sign = c.mode === 'deboss' ? -1 : 1;
  levelDefs.forEach((lv, li) => {
    const loops = lv.loops();
    lap('trace'); report.levels++; report.loops += loops.length;
    const step = Math.abs(lv.step - 1) < 0.04 ? 1 : lv.step, hAfter = hBefore + step;   // plateau heights come from histogram buckets: ≈1 means a full step
    const zFrom = T + sign * dep * hBefore, zTo = T + sign * dep * hAfter; hBefore = hAfter;
    void li;
    const olPts = loopPoints(outline, 12);
    for (const reg of regions(loops)) {
      // regions that never touch the plate (partial shapes cut by the trace window) are not built
      const rp = loopPoints(mm(reg.outer), 4);
      if (!rp.some((q) => inside(q, olPts)) && !inside(olPts[0], rp) && !olPts.some((q) => inside(q, rp))) continue;
      const z0 = zFrom, z1 = zTo;
      if (through) {
        const face = K.makeFace(loopWire(K, mm(reg.outer), -1), reg.holes.map((h) => loopWire(K, mm(h), -1)));
        tools.push({ solid: K.basicFaceExtrusion(face, new K.Vector([0, 0, T + 2])) as Shape, pts: loopPoints(mm(reg.outer), 4) }); continue;
      }
      // wall of the pocket/boss: ruled between the region grown by half the bevel (at the plate surface) and shrunk by half (at the floor/top)
      // both offsets come from the same loop analytically (offset.ts), so they have the same edges and loft cleanly
      const off = (lp: Loop, z: number, d: number, hole: boolean) => loopWire(K, offsetLoop(mm(lp), hole ? -d : d), z);
      (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`TOOL ${tools.length} z ${z0.toFixed(2)}->${z1.toFixed(2)}`);
      const cO = circleOf(mm(reg.outer)), cH = reg.holes.map((h) => circleOf(mm(h)));
      if (cO && cO.r > bev / 2 + 1e-3 && cH.every((h) => h && h.r > bev / 2 + 1e-3)) {
        let solid = coneSolid(K, cO.c, cO.r + bev / 2, z0, cO.r - bev / 2, z1);
        if (cH.length) solid = solid.cut(K.makeCompound((cH as { c: P2; r: number }[]).map((h) => coneSolid(K, h.c, h.r - bev / 2, z0, h.r + bev / 2, z1))) as never) as Shape;
        tools.push({ solid, pts: loopPoints(mm(reg.outer), 4) }); continue;
      }
      const polyO = polygonOf(mm(reg.outer)), polyH = reg.holes.map((h) => polygonOf(mm(h)));
      if (polyO && polyH.every(Boolean)) {
        // straight-edged region: exact mitred offsets and planar faces
        let solid = prismoid(K, offsetPolygon(polyO, bev / 2), z0, offsetPolygon(polyO, -bev / 2), z1);
        if (polyH.length) solid = solid.cut(K.makeCompound((polyH as P2[][]).map((cw) => prismoid(K, offsetPolygon([...cw].reverse(), -bev / 2).reverse(), z0, offsetPolygon([...cw].reverse(), bev / 2).reverse(), z1))) as never) as Shape;
        tools.push({ solid, pts: loopPoints(mm(reg.outer), 4) }); continue;
      }
      try {
        let solid = K.loft([off(reg.outer, z0, bev / 2, false), off(reg.outer, z1, -bev / 2, false)], { ruled: true }) as Shape;
        if (!(K.measureVolume(solid) > 0)) throw new Error('bad loft');
        if (reg.holes.length) solid = solid.cut(K.makeCompound(reg.holes.map((h) => K.loft([off(h, z0, bev / 2, true), off(h, z1, -bev / 2, true)], { ruled: true }) as Shape)) as never) as Shape;
        tools.push({ solid, pts: loopPoints(mm(reg.outer), 4) });
      } catch {
        // a feature too narrow for the bevel: straight walls
        const face = K.makeFace(loopWire(K, mm(reg.outer), Math.min(z0, z1)), reg.holes.map((h) => loopWire(K, mm(h), Math.min(z0, z1))));
        tools.push({ solid: K.basicFaceExtrusion(face, new K.Vector([0, 0, Math.abs(z1 - z0)])) as Shape, pts: loopPoints(mm(reg.outer), 4) });
      }
    }
  });
  lap('tools');
  if (base > 0) {
    const inset = K.makeFace(offsetOutline(K, c, c.mode === 'deboss' ? T - dep * base : T, -c.border));
    const slab = K.basicFaceExtrusion(inset, new K.Vector([0, 0, c.mode === 'deboss' ? dep * base + 1 : dep * base])) as Shape;
    body = c.mode === 'deboss' ? body.cut(slab as never) as Shape : body.fuse(slab as never) as Shape;
    lap('base');
  }
  if (tools.length) {
    // relief stops at the plain border: tools that stay clear of it are used as they are, the few that reach it are trimmed to the outline pulled in by `border`
    const ol = loopPoints(outline, 24);
    const segD = (p: P2) => { let best = Infinity; for (let i = 0; i < ol.length; i++) { const a = ol[i], b = ol[(i + 1) % ol.length], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-18, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2)); best = Math.min(best, Math.hypot(p[0] - a[0] - ex * t, p[1] - a[1] - ey * t)); } return best; };
    const clear = (t: { pts: P2[] }) => t.pts.every((q) => inside(q, ol) && segD(q) >= c.border + bev);
    const free = tools.filter(clear), edge = tools.filter((t) => !clear(t));
    report.notes = []; lap('classify');
    const parts: Shape[] = free.map((t) => t.solid);
    if (edge.length) {
      const clip = K.basicFaceExtrusion(K.makeFace(offsetOutline(K, c, -dep - 2, -c.border)), new K.Vector([0, 0, 2 * dep + T + 4])) as Shape;
      for (const t of edge) { try { const x = clip.intersect(t.solid as never) as Shape; if (K.measureVolume(x) > 1e-6) parts.push(x); } catch { /* the tool lies outside the relief area */ } }
    }
    lap('trim');
    const all = K.makeCompound(parts);
    body = c.mode === 'emboss' ? body.fuse(all as never) : body.cut(all as never);
    lap('cut');
  }
  report.ms = performance.now() - t0;
  return { solid: asSolid(K, body), report };
}

/** Outline pulled in (d < 0) or pushed out (d > 0) by |d|, as a wire at height z: exact offset curves with round/trimmed corner joins. */
export function offsetOutline(K: Kernel, c: Design['coaster'] & object, z: number, d: number) { return loopWire(K, offsetLoopOf(c, d), z); }

/** A boolean result as a single solid when it is one. */
export function asSolid(K: Kernel, shape: Shape): Shape {
  const sol = (shape as any).solids as Shape[] | undefined;   // eslint-disable-line @typescript-eslint/no-explicit-any
  return sol && sol.length === 1 ? sol[0] : shape;
}

/** The case: floor and wall as one solid (origin at the centre, z from 0), with the finger notch at the front (−y). */
export function buildCase(K: Kernel, d: Design): { solid: Shape; report: { ms: number; notes: string[] } } {
  const t0 = performance.now(), c = d.coaster!, notes: string[] = [];
  const outline = outlineLoop(c), H = caseHeight(c), F = c.floor, outer = c.gap + c.wall;
  const ext = (w: any, z0: number, h: number) => K.basicFaceExtrusion(K.makeFace(w), new K.Vector([0, 0, h])) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
  let body = ext(offsetOutline(K, c, 0, outer), 0, H);
  body = body.cut(ext(offsetOutline(K, c, F, c.gap), F, H)) as Shape;
  if (c.notch > 0) {
    const w2 = c.notch / 2, rr = Math.min(4, w2 * 0.3, (H - F) * 0.5), y0 = 0, L = Math.max(...loopPoints(outline, 6).map((q) => Math.hypot(q[0], q[1]))) + outer + 2;
    const P = (x: number, z: number): [number, number, number] => [x, y0, z], top = H + 1;
    const arc = (a: [number, number, number], m: [number, number, number], b: [number, number, number]) => K.makeThreePointArc(a, m, b);
    const k = rr * (1 - Math.SQRT1_2);
    const edges = [
      K.makeLine(P(-w2 - rr, top), P(-w2 - rr, H)), arc(P(-w2 - rr, H), P(-w2 - k, H - k), P(-w2, H - rr)),
      K.makeLine(P(-w2, H - rr), P(-w2, F)), K.makeLine(P(-w2, F), P(w2, F)), K.makeLine(P(w2, F), P(w2, H - rr)),
      arc(P(w2, H - rr), P(w2 + k, H - k), P(w2 + rr, H)), K.makeLine(P(w2 + rr, H), P(w2 + rr, top)), K.makeLine(P(w2 + rr, top), P(-w2 - rr, top)),
    ];
    const slot = K.basicFaceExtrusion(K.makeFace(K.assembleWire(edges)), new K.Vector([0, -L, 0])) as Shape;
    body = body.cut(slot) as Shape;
  }
  return { solid: asSolid(K, body), report: { ms: performance.now() - t0, notes } };
}
export { caseHeight };
