// Coaster plates and case as exact CAD solids, built in the OpenCascade kernel.
//  • outline: exact arcs/lines, or curve pieces within 0.1 µm of the section formula (outline.ts)
//  • relief: the pattern's own formula is traced to exact loops (trace.ts); the walls are ruled bevels between the
//    region offset outward and inward by half the bevel width; the pockets/bosses are cut/fused as solids
//  • the case: outline offsets, floor, wall, and a parallel-sided finger notch with rounded top corners
import type { Design } from '../workbench/design';
import { planarPattern, warpUV, warped } from '../workbench/design';
import { EXACT_PATTERNS } from './allowed';
import { caseHeight } from '../workbench/coaster';
import { PATTERNS } from '../workbench/reliefs';
import type { Kernel } from './kernel';
import { loopWire, offsetPolygon, polygonOf, type Loop, type P2 } from './curves';
import { offsetLoopOf, outlineLoop } from './outline';
import { offsetLoop } from './offset';
import { loopPoints, polyArea, traceRegion } from './trace';
import { heightSolid, type HeightGrid } from './heightSurface';
import { progress } from './progress';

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

/** The kernel's own validity check (BRepCheck): a malformed solid must never reach a boolean. */
export function isValidShape(K: Kernel, s: Shape): boolean {
  try { const oc = (K as any).getOC(); const a = new oc.BRepCheck_Analyzer((s as any).wrapped, true, false), ok = a.IsValid() as boolean; a.delete?.(); return ok; } catch { return true; }   // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The kernel's shape fixer: a solid it flags as invalid is repaired when it can be; returns the valid shape, or null. */
export function repairShape(K: Kernel, s: Shape): Shape | null {
  if (isValidShape(K, s)) return s;
  try {
    const oc = (K as any).getOC(), fix = new oc.ShapeFix_Shape((s as any).wrapped);   // eslint-disable-line @typescript-eslint/no-explicit-any
    fix.Perform(); const fixed = (K as any).cast(fix.Shape()) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
    fix.delete?.();
    return isValidShape(K, fixed) ? fixed : null;
  } catch { return null; }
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
/** Height-surface grid for sharp patterns: spacing = bevel width × FINE_K, not below FINE_MIN mm. */
const ENV = (k: string, def: number) => { try { const v = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]; return v ? Number(v) : def; } catch { return def; } };
export const FINE_K = ENV('FINE_K', 1), FINE_MIN = ENV('FINE_MIN', 0.6);
export function buildPlate(K: Kernel, d: Design, force?: 'exact' | 'surface'): { solid: Shape; report: PlateReport } {
  const rl = d.relief, pattern = rl.kind !== 'smooth' && rl.depth !== 0 && rl.kind !== 'image' && d.coaster!.mode !== 'through';
  // Patterns the kernel combines as traced outlines keep their sharp, exact edges. Every other pattern (and any edited sharp one) is a fitted height surface:
  // decided up front, because the sharp route can grind for minutes before it fails. A sharp build that fails quickly falls back to the surface too.
  const surfaceFirst = pattern && force !== 'exact' && (force === 'surface' || !EXACT_PATTERNS.has(rl.kind) || (warped(rl) && !!planarPattern(rl, 10).geo));
  if (surfaceFirst) return buildPlateWith(K, d, true);
  if (!pattern || force === 'exact') return buildPlateWith(K, d, false);
  try {
    const r = buildPlateWith(K, d, false);
    if (r.report.supported) return r;
  } catch { /* the kernel threw: the surface route below */ }
  const r = buildPlateWith(K, d, true);
  (r.report.notes ??= []).push('the traced sharp route failed, so the pattern is a fitted surface');
  return r;
}

function buildPlateWith(K: Kernel, d: Design, surface: boolean): { solid: Shape; report: PlateReport } {
  const t0 = performance.now(), c = d.coaster!, rl = d.relief, T = c.thickness;
  const outline = outlineLoop(c);
  let body: Shape = K.basicFaceExtrusion(K.makeFace(loopWire(K, outline, 0)), new K.Vector([0, 0, T])) as Shape;
  const report: PlateReport = { levels: 0, loops: 0, supported: true, ms: 0, laps: {} };
  let lastT = performance.now(); const lap = (k: string) => { const n = performance.now(); report.laps![k] = Math.round(n - lastT); lastT = n; (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`LAP ${k} ${report.laps![k]}`); };
  progress('Preparing', 0);
  const reliefOn = rl.kind !== 'smooth' && rl.depth !== 0;
  if (!reliefOn) { report.ms = performance.now() - t0; return { solid: body, report }; }
  const cell = c.diameter / Math.max(1, Math.round(rl.count)), pat = planarPattern(rl, cell), g = pat.geo, p = rl.kind === 'image' ? null : PATTERNS.find((x) => x.id === rl.kind);
  const unsupported = (reason: string) => { report.supported = false; report.reason = reason; report.ms = performance.now() - t0; return { solid: body, report }; };
  /** Smooth relief (no sharp edges): a fitted B-spline height surface, intersected with the exact outline. */
  const smoothPlate = (fine = false): { solid: Shape; report: PlateReport } => {
    const bev = pat.bev, R = c.diameter / 2 * 1.03, dep = Math.min(rl.depth, c.mode === 'deboss' ? T - 0.8 : 6), sign = c.mode === 'deboss' ? -1 : 1;
    // grid spacing from the pattern's size (≈8 samples per cell): a smooth field is captured by a coarse bicubic surface, and a light surface keeps the kernel's boolean fast
    const spacing = fine ? Math.max(FINE_MIN, Math.min(1.5, bev * FINE_K)) : Math.min(2.5, Math.max(0.8, cell / 8)), nPts = Math.ceil((2 * R) / spacing) + 1, step = (2 * R) / (nPts - 1), ol = loopPoints(outline, 24), ramp = Math.max(bev, spacing * 1.5);
    const sd = (x: number, y: number) => { let best = Infinity; for (let i = 0; i < ol.length; i++) { const a = ol[i], b = ol[(i + 1) % ol.length], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-18, t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / l2)); best = Math.min(best, Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t)); } return inside([x, y], ol) ? -best : best; };
    const grid: HeightGrid = { x0: -R, y0: -R, nx: nPts, ny: nPts, dx: step, dy: step, z: new Float32Array(nPts * nPts) };
    for (let i = 0; i < nPts; i++) for (let j = 0; j < nPts; j++) {
      const x = -R + i * step, y = -R + j * step, k = Math.min(1, Math.max(0, (-sd(x, y) - c.border) / ramp + 0.5));
      grid.z[i * nPts + j] = T + sign * dep * pat.height(x / cell, y / cell) * k;
    }
    lap('height field');
    const under = heightSolid(K, grid, 0, 2e-3);
    lap('surface');
    const outlinePrism = K.basicFaceExtrusion(K.makeFace(loopWire(K, outline, 0)), new K.Vector([0, 0, T + dep + 6])) as Shape;   // starts at the plate's flat bottom, reaches above the surface
    const plate = outlinePrism.intersect(under as never) as Shape;
    lap('intersect');
    const v = K.measureVolume(plate), vPlain = K.measureVolume(body);
    (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`SMOOTH v=${v.toFixed(1)} plain=${vPlain.toFixed(1)} valid=${isValidShape(K, plate)} type=${(plate as any).constructor.name}`);
    if (!(v > 0) || !isValidShape(K, plate) || Math.abs(v - vPlain) > vPlain * 0.5) return unsupported('the kernel could not combine the smooth relief with the plate');
    (report.notes ??= []).push(`smooth relief: bicubic surface through ${nPts}×${nPts} samples of the pattern formula (${spacing.toFixed(1)} mm apart); border ramp ${ramp.toFixed(1)} mm`);
    report.ms = performance.now() - t0;
    return { solid: asSolid(K, plate), report };
  };
  /** Hybrid relief (smooth shading with sharp jumps): the formula's own height is a bicubic surface on each side of the traced jump outline,
   *  joined by vertical walls on that outline. */
  const hybridPlate = (): { solid: Shape; report: PlateReport } => {
    const iso = g!.levels[0].iso ?? 0.5, bev = pat.bev, R = c.diameter / 2 * 1.03, dep = Math.min(rl.depth, c.mode === 'deboss' ? T - 0.8 : 6), sign = c.mode === 'deboss' ? -1 : 1;
    const spacing = Math.min(3.5, Math.max(1.5, cell / 5)), nPts = Math.ceil((2 * R) / spacing) + 1, step = (2 * R) / (nPts - 1), ol = loopPoints(outline, 24), ramp = Math.max(bev, spacing * 1.5);
    const seed = pat.seed ?? 1, sh = rl.sharp ?? 1, inv = !!rl.invert, fn = (u: number, v: number) => { const [a, b] = warpUV(rl, u, v); return p!.fn(a, b, seed); };
    const sd = (x: number, y: number) => { let best = Infinity; for (let i = 0; i < ol.length; i++) { const a = ol[i], b = ol[(i + 1) % ol.length], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-18, t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / l2)); best = Math.min(best, Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t)); } return inside([x, y], ol) ? -best : best; };
    const zA = new Float32Array(nPts * nPts), zB = new Float32Array(nPts * nPts), okA = new Uint8Array(nPts * nPts), okB = new Uint8Array(nPts * nPts);
    for (let i = 0; i < nPts; i++) for (let j = 0; j < nPts; j++) {
      const x = -R + i * step, y = -R + j * step, raw = fn(x / cell, y / cell), k = Math.min(1, Math.max(0, (-sd(x, y) - c.border) / ramp + 0.5));
      let h = Math.min(1, Math.max(0, raw)); if (sh !== 1) h = h ** sh; if (inv) h = 1 - h;
      const z = T + sign * dep * h * k, idx = i * nPts + j;
      if (raw > iso) { zA[idx] = z; okA[idx] = 1; } else { zB[idx] = z; okB[idx] = 1; }
    }
    // beyond its own region each side's surface continues with the nearest values (it is cut away there), so it stays smooth up to the jump
    const fill = (z: Float32Array, ok: Uint8Array) => {
      for (let pass = 0; pass < nPts * 2; pass++) {
        let left = 0; const add: [number, number][] = [];
        for (let i = 0; i < nPts; i++) for (let j = 0; j < nPts; j++) {
          const idx = i * nPts + j; if (ok[idx]) continue; left++;
          let sum = 0, n = 0;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < nPts && b < nPts && ok[a * nPts + b]) { sum += z[a * nPts + b]; n++; } }
          if (n) add.push([idx, sum / n]);
        }
        if (!left) return; if (!add.length) { for (let k = 0; k < z.length; k++) if (!ok[k]) { z[k] = T; ok[k] = 1; } return; }
        for (const [idx, v] of add) { z[idx] = v; ok[idx] = 1; }
      }
    };
    fill(zA, okA); fill(zB, okB); lap('height fields');
    const grid = (z: Float32Array): HeightGrid => ({ x0: -R, y0: -R, nx: nPts, ny: nPts, dx: step, dy: step, z });
    const underA = heightSolid(K, grid(zA), 0, 0), underB = heightSolid(K, grid(zB), 0, 0); lap('surfaces');
    // the jump outline (region A = the formula above the jump level), extruded into vertical walls
    const res = Math.max(24, Math.min(80, Math.ceil(cell / 0.3))), win = R / cell + 0.7;
    const loops = traceRegion((u, v) => fn(u, v), { u0: -win, u1: win, v0: -win, v1: win, res, iso, tol: 1e-4 / cell }); lap('trace'); report.levels = 1; report.loops = loops.length;
    const prisms = regions(loops).map((reg) => K.basicFaceExtrusion(K.makeFace(loopWire(K, scaleLoop(reg.outer, cell), -1), reg.holes.map((h) => loopWire(K, scaleLoop(h, cell), -1))), new K.Vector([0, 0, T + dep + 8])) as Shape);
    const regionA = K.makeCompound(prisms) as Shape;
    const outlinePrism = K.basicFaceExtrusion(K.makeFace(loopWire(K, outline, 0)), new K.Vector([0, 0, T + dep + 6])) as Shape;
    const plateA = outlinePrism.intersect(underA as never) as Shape, partA = plateA.intersect(regionA as never) as Shape; lap('side A');
    const plateB = outlinePrism.intersect(underB as never) as Shape, partB = plateB.cut(regionA as never) as Shape; lap('side B');
    const plate = partA.fuse(partB as never) as Shape; lap('join');
    const v = K.measureVolume(plate), vPlain = K.measureVolume(body);
    (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`HYBRID v=${v.toFixed(1)} plain=${vPlain.toFixed(1)} valid=${isValidShape(K, plate)}`);
    if (!(v > 0) || !isValidShape(K, plate) || Math.abs(v - vPlain) > vPlain * 0.5) return unsupported('the kernel could not combine the hybrid relief with the plate');
    (report.notes ??= []).push(`hybrid relief: bicubic surfaces through ${nPts}×${nPts} samples (${spacing.toFixed(1)} mm apart) on each side of the traced jump outline, vertical walls on the jumps`);
    report.ms = performance.now() - t0;
    return { solid: asSolid(K, plate), report };
  };
  const vec = rl.kind === 'image' ? rl.vec : undefined;
  if (surface && !vec && rl.kind !== 'image' && c.mode !== 'through') return smoothPlate(true);
  if (vec && rl.invert) return unsupported('inverted imported drawing');
  if (!vec && g && warped(rl)) return unsupported('a sharp-edged pattern cannot be turned or stretched in the exact CAD: use a smooth pattern, or reset the edits');
  if (vec && warped(rl)) return unsupported('an imported drawing cannot be turned, swirled or stretched');
  if (rl.kind === 'image' && !vec) return unsupported('a bitmap picture has no exact outline: import an SVG or DXF drawing');
  if (!vec && rl.kind !== 'image' && (!g || !g.sharp) && c.mode !== 'through') return smoothPlate();
  if (!vec && g && g.sharp && g.hybrid && p && c.mode !== 'through') return hybridPlate();
  if (!vec && (!g || !g.sharp || g.hybrid || !p)) return unsupported(!g ? 'smooth relief (fitted surface, later phase)' : 'hybrid shading (fitted surface, later phase)');
  const base = vec || !g ? 0 : g.base < 0.06 ? 0 : g.base;   // base is a histogram-bucket centre: ~0 means flat
  if (base > 0 && c.mode === 'through') return unsupported('stepped pattern cut through');
  const through = c.mode === 'through', bev = pat.bev, dep = Math.min(rl.depth, through ? T : c.mode === 'deboss' ? T - 0.8 : 6);
  const R = c.diameter / 2 * 1.04, win = R / cell + 0.7, seed = pat.seed ?? 1, invert = !!rl.invert;
  const sh = rl.sharp ?? 1;
  const field = (u: number, v: number) => { const [wu, wv] = warpUV(rl, u, v); const raw = p!.fn(wu, wv, seed), f = sh !== 1 ? Math.max(0, Math.min(1, raw)) ** sh : raw; return invert ? -f : f; };
  const res = Math.max(24, Math.min(80, Math.ceil(cell / 0.3)));
  const tools: { solid: Shape; pts: P2[]; vertical?: () => Shape }[] = [], tileTools: typeof tools = [], target = vec ? tileTools : tools;
  const mm = (lp: Loop) => scaleLoop(lp, cell);
  // where the relief regions come from: the traced formula levels of a library pattern, or the tiles of an imported drawing (exact curves, no tracing)
  const shift = (lp: Loop, dx: number, dy: number): Loop => ({ start: [lp.start[0] + dx, lp.start[1] + dy], segs: lp.segs.map((q) => q.k === 'L' ? { k: 'L', to: [q.to[0] + dx, q.to[1] + dy] } : q.k === 'A' ? { k: 'A', mid: [q.mid[0] + dx, q.mid[1] + dy], to: [q.to[0] + dx, q.to[1] + dy] } : q.k === 'B' ? { k: 'B', c1: [q.c1[0] + dx, q.c1[1] + dy], c2: [q.c2[0] + dx, q.c2[1] + dy], to: [q.to[0] + dx, q.to[1] + dy] } : { k: 'P', ctrl: q.ctrl.map((z) => [z[0] + dx, z[1] + dy] as P2), to: [q.to[0] + dx, q.to[1] + dy] }) });
  const levelDefs: { step: number; loops: () => Loop[] }[] = vec
    ? [{ step: 1, loops: () => vec.loops }]   // one tile: its pockets are built once and copied to every tile that reaches the plate
    : g!.levels.map((lv) => ({ step: lv.step, loops: () => traceRegion(field, { u0: -win, u1: win, v0: -win, v1: win, res, iso: invert ? -(lv.iso ?? 0.5) : (lv.iso ?? 0.5), tol: 1e-4 / cell }) }));
  // stepped patterns: the whole relief area first sits at the base level, then every level rises (or sinks) from the one below
  let hBefore = base;
  const sign = c.mode === 'deboss' ? -1 : 1;
  levelDefs.forEach((lv, li) => {
    progress('Tracing pattern outlines', 0);
    const loops = lv.loops();
    progress('Tracing pattern outlines', 1);
    lap('trace'); report.levels++; report.loops += loops.length;
    const step = Math.abs(lv.step - 1) < 0.04 ? 1 : lv.step, hAfter = hBefore + step;   // plateau heights come from histogram buckets: ≈1 means a full step
    const zFrom = T + sign * dep * hBefore, zTo = T + sign * dep * hAfter; hBefore = hAfter;
    void li;
    const olPts = loopPoints(outline, 12), allRegions = regions(loops);
    let doneRegions = 0;
    for (const reg of allRegions) {
      progress('Shaping pockets', doneRegions++ / Math.max(1, allRegions.length));
      // regions that never touch the plate (partial shapes cut by the trace window) are not built
      const rp = loopPoints(mm(reg.outer), 4);
      if (!vec && !rp.some((q) => inside(q, olPts)) && !inside(olPts[0], rp) && !olPts.some((q) => inside(q, rp))) continue;
      const z0 = zFrom, z1 = zTo;
      const vertical = (): Shape => { const zz = Math.min(z0, z1), face = K.makeFace(loopWire(K, mm(reg.outer), zz), reg.holes.map((h) => loopWire(K, mm(h), zz))); return K.basicFaceExtrusion(face, new K.Vector([0, 0, Math.max(0.05, Math.abs(z1 - z0))])) as Shape; };
      const add = (solid: Shape) => { const ok = isValidShape(K, solid); if (!ok) (report.notes ??= []).push('a pocket has straight walls (its bevel solid was malformed)'); target.push({ solid: ok ? solid : vertical(), pts: loopPoints(mm(reg.outer), 4), vertical }); };
      if (through) {
        const face = K.makeFace(loopWire(K, mm(reg.outer), -1), reg.holes.map((h) => loopWire(K, mm(h), -1)));
        target.push({ solid: K.basicFaceExtrusion(face, new K.Vector([0, 0, T + 2])) as Shape, pts: loopPoints(mm(reg.outer), 4) }); continue;
      }
      // wall of the pocket/boss: ruled between the region grown by half the bevel (at the plate surface) and shrunk by half (at the floor/top)
      // both offsets come from the same loop analytically (offset.ts), so they have the same edges and loft cleanly
      const off = (lp: Loop, z: number, d: number, hole: boolean) => loopWire(K, offsetLoop(mm(lp), hole ? -d : d), z);
      (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`TOOL ${tools.length} z ${z0.toFixed(2)}->${z1.toFixed(2)}`);
      const cO = circleOf(mm(reg.outer)), cH = reg.holes.map((h) => circleOf(mm(h)));
      if (cO && cO.r > bev / 2 + 1e-3 && cH.every((h) => h && h.r > bev / 2 + 1e-3)) {
        let solid = coneSolid(K, cO.c, cO.r + bev / 2, z0, cO.r - bev / 2, z1);
        if (cH.length) solid = solid.cut(K.makeCompound((cH as { c: P2; r: number }[]).map((h) => coneSolid(K, h.c, h.r - bev / 2, z0, h.r + bev / 2, z1))) as never) as Shape;
        add(solid); continue;
      }
      const polyO = polygonOf(mm(reg.outer)), polyH = reg.holes.map((h) => polygonOf(mm(h)));
      if (polyO && polyH.every(Boolean)) {
        // straight-edged region: exact mitred offsets and planar faces
        let solid = prismoid(K, offsetPolygon(polyO, bev / 2), z0, offsetPolygon(polyO, -bev / 2), z1);
        if (polyH.length) solid = solid.cut(K.makeCompound((polyH as P2[][]).map((cw) => prismoid(K, offsetPolygon([...cw].reverse(), -bev / 2).reverse(), z0, offsetPolygon([...cw].reverse(), bev / 2).reverse(), z1))) as never) as Shape;
        add(solid); continue;
      }
      try {
        let solid = K.loft([off(reg.outer, z0, bev / 2, false), off(reg.outer, z1, -bev / 2, false)], { ruled: true }) as Shape;
        if (!(K.measureVolume(solid) > 0)) throw new Error('bad loft');
        if (reg.holes.length) solid = solid.cut(K.makeCompound(reg.holes.map((h) => K.loft([off(h, z0, bev / 2, true), off(h, z1, -bev / 2, true)], { ruled: true }) as Shape)) as never) as Shape;
        add(solid);
      } catch {
        // a feature too narrow for the bevel: straight walls
        const face = K.makeFace(loopWire(K, mm(reg.outer), Math.min(z0, z1)), reg.holes.map((h) => loopWire(K, mm(h), Math.min(z0, z1))));
        target.push({ solid: K.basicFaceExtrusion(face, new K.Vector([0, 0, Math.abs(z1 - z0)])) as Shape, pts: loopPoints(mm(reg.outer), 4) });
      }
    }
  });
  if (vec) {
    // copy the tile's pockets to every tile whose square reaches the plate
    const n = Math.ceil(win), olP = loopPoints(outline, 12);
    for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) {
      if (Math.hypot((i + 0.5) * cell, (j + 0.5) * cell) > c.diameter / 2 * 1.04 + cell * 0.8) continue;
      const dx = i * cell, dy = j * cell;
      for (const t of tileTools) {
        const pts = t.pts.map((q) => [q[0] + dx, q[1] + dy] as P2);
        if (!pts.some((q) => inside(q, olP)) && !inside(olP[0], pts) && !olP.some((q) => inside(q, pts))) continue;
        tools.push({ solid: (t.solid as any).clone().translate(dx, dy, 0) as Shape, pts, vertical: t.vertical ? () => (t.vertical!() as any).clone().translate(dx, dy, 0) as Shape : undefined });   // eslint-disable-line @typescript-eslint/no-explicit-any
      }
    }
  }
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
    // imported drawings and glyphs may overlap themselves: tools whose boxes meet are fused first, because one boolean may not be given overlapping tools
    if (vec && tools.length > 1) {
      const box = tools.map((t) => (t.solid as any).boundingBox.bounds as [number[], number[]]);   // eslint-disable-line @typescript-eslint/no-explicit-any
      const par = tools.map((_, i) => i), find = (x: number): number => (par[x] === x ? x : (par[x] = find(par[x])));
      for (let a = 0; a < tools.length; a++) for (let b = a + 1; b < tools.length; b++) if (box[a][0][0] <= box[b][1][0] && box[b][0][0] <= box[a][1][0] && box[a][0][1] <= box[b][1][1] && box[b][0][1] <= box[a][1][1]) par[find(a)] = find(b);
      const groups = new Map<number, number[]>(); tools.forEach((_, i) => (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))!).push(i));
      const merged: { solid: Shape; pts: P2[] }[] = [];
      for (const ids of groups.values()) { let sol = tools[ids[0]].solid; for (const i of ids.slice(1)) sol = sol.fuse(tools[i].solid as never) as Shape; merged.push({ solid: sol, pts: ids.flatMap((i) => tools[i].pts) }); }
      tools.length = 0; tools.push(...merged.map((m) => ({ ...m, vertical: undefined }))); lap('fuse tools');
    }
    (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`TOOLVOLS ${tools.map((t) => K.measureVolume(t.solid).toFixed(1)).join(',')}`);
    const free = tools.filter(clear), edge = tools.filter((t) => !clear(t));
    report.notes = []; lap('classify');
    const parts: Shape[] = free.map((t) => t.solid);
    let dropped = 0;
    if (edge.length) {
      const clip = K.basicFaceExtrusion(K.makeFace(offsetOutline(K, c, -dep - 2, -c.border)), new K.Vector([0, 0, 2 * dep + T + 4])) as Shape;
      let doneEdge = 0;
      for (const t of edge) {
        progress('Trimming at the border', doneEdge++ / Math.max(1, edge.length));
        let x: Shape | null = null;
        try {
          const first = clip.intersect(t.solid as never) as Shape;
          x = repairShape(K, first);
          if (!x && t.vertical) { (report.notes ??= []).push('a border pocket has straight walls'); x = repairShape(K, clip.intersect(t.vertical() as never) as Shape); }
          if (!x) x = first;   // not certified by the analyzer: still tried, and the final solid is checked (valid and a plausible weight) before it is accepted
        } catch { x = null; }
        if (!x) { dropped++; continue; }
        let v = 0; try { v = K.measureVolume(x); } catch { v = 0; }
        if (v > 1e-6) parts.push(x);   // a tool wholly outside the relief area simply has nothing left
      }
      if (dropped) return unsupported(`the kernel could not trim ${dropped} pocket${dropped > 1 ? 's' : ''} at the border`);
    }
    lap('trim');
    // The boolean is checked, because an edge that lands exactly on another edge can make a kernel boolean return nonsense:
    // the result must weigh between "nothing happened" and "every tool fully used". If not: tool by tool, then nudged by 1 µm.
    progress('Cutting the plate', 0);
    const vPlain = K.measureVolume(body), vTools = parts.reduce((a, q) => a + Math.abs(K.measureVolume(q)), 0), emboss = c.mode === 'emboss';
    const plausible = (b: Shape) => { const v = K.measureVolume(b); (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`PLAUS v=${v.toFixed(1)} plain=${vPlain.toFixed(1)} tools=${vTools.toFixed(1)}`); return Number.isFinite(v) && isValidShape(K, b) && (emboss ? v >= vPlain - 1e-3 && v <= vPlain + vTools * 1.01 : v <= vPlain + 1e-3 && v >= vPlain - vTools * 1.01); };
    const apply = (shapes0: Shape[], one: boolean): Shape => { const shapes = shapes0.map((q) => (q as any).clone() as Shape); let b = (body as any).clone() as Shape; if (one) { for (const q of shapes) { try { b = emboss ? b.fuse(q as never) as Shape : b.cut(q as never) as Shape; (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`STEP tool ${K.measureVolume(q).toFixed(1)} faces ${(q as any).faces.length} -> body ${K.measureVolume(b).toFixed(1)}`); } catch (e) { (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`STEPFAIL tool ${K.measureVolume(q).toFixed(1)} faces ${(q as any).faces.length} ${String(e).slice(0, 30)}`); throw e; } } return b; } const all = K.makeCompound(shapes); return emboss ? b.fuse(all as never) as Shape : b.cut(all as never) as Shape; };
    let result: Shape | null = null;
    try { const b = apply(parts, false); if (plausible(b)) result = b; } catch { /* retry below */ }
    if (!result) { try { const b = apply(parts, true); if (plausible(b)) { result = b; (report.notes ??= []).push('relief cut tool by tool (a degenerate contact in the first attempt)'); } } catch { /* retry below */ } }
    if (!result) { try { const moved = parts.map((q) => (q as any).clone().translate(1e-3, 7e-4, 0) as Shape); const b = apply(moved, true); if (plausible(b)) { result = b; (report.notes ??= []).push('relief shifted by 1 µm to avoid a degenerate contact'); } } catch { /* give up below */ } }   // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!result) return unsupported('the kernel could not combine this relief with the plate (degenerate contact)');
    body = result;
    lap('cut');
    progress('Cutting the plate', 1);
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
  progress('Building the case', 0);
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
