// Coaster set as CAD solids and their tessellation. The 3D view, the STEP file and every mesh export are made from
// the same kernel solids, so what is shown is what is exported: curved faces are smooth inside a face and edges are
// the model's true B-rep edges.
import type { Design } from '../workbench/design';
import { caseHeight } from '../workbench/coaster';
import type { ExportScope } from '../workbench/meshbuild';
import { buildCase, buildPlate, type PlateReport } from './coasterCad';
import type { Kernel } from './kernel';
import { progress } from './progress';

type Shape = ReturnType<Kernel['makeBaseBox']>;
export interface CadPart { name: string; shape: Shape; dx: number; dy: number }
export interface CadSet { parts: CadPart[]; reports: Record<string, unknown>; supported: boolean; reason?: string }
export type TessQuality = 'view' | 'export';
const TOL: Record<TessQuality, [number, number]> = { view: [0.02, 0.12], export: [0.008, 0.08] };
/** Export meshing rungs, coarse to fine (tolerance mm, angular rad), and the most triangles one part may have (about a 40 MB STL). */
export const EXPORT_LADDER: [number, number][] = [[0.06, 0.2], [0.024, 0.14], [0.008, 0.08]];
export const EXPORT_TRIANGLES = 800_000;

const cache = new Map<string, CadSet>();
const keyOf = (d: Design) => JSON.stringify({ c: d.coaster, r: { ...d.relief, map: d.relief.map ? d.relief.map.data.length : 0 } });

/** The set laid out as in the mesh exports: case at the origin, plates beside it. `plates` limits how many plates are listed. */
export function coasterSolids(K: Kernel, d: Design, plates: number): CadSet {
  const c = d.coaster!, key = keyOf(d);
  let set = cache.get(key);
  if (!set) {
    const plate = buildPlate(K, d), reports: Record<string, unknown> = { plate: plate.report };
    set = { parts: [], reports, supported: plate.report.supported, reason: plate.report.reason };
    const R = c.diameter / 2, Rc = R + c.gap + c.wall;
    if (c.caseOn) { const cs = buildCase(K, d); reports.case = cs.report; set.parts.push({ name: 'case', shape: cs.solid, dx: 0, dy: 0 }); }
    const startX = c.caseOn ? Rc + R + 12 : 0, perRow = Math.max(1, Math.ceil(Math.sqrt(c.count)));
    for (let k = 0; k < c.count; k++) set.parts.push({ name: `plate-${k + 1}`, shape: plate.solid, dx: startX + (k % perRow) * (2 * R + 8), dy: Math.floor(k / perRow) * (2 * R + 8) });
    if (cache.size > 3) cache.delete(cache.keys().next().value!);
    cache.set(key, set);
  }
  const keep = set.parts.filter((p) => !p.name.startsWith('plate-') || Number(p.name.slice(6)) <= plates);
  return { ...set, parts: keep };
}
export const scopePlates = (d: Design, scope: ExportScope) => (scope === 'case' ? 0 : scope === 'plate' ? 1 : d.coaster!.count);
export const scopeParts = (set: CadSet, scope: ExportScope) => set.parts.filter((p) => (scope === 'all' ? true : scope === 'case' ? p.name === 'case' : p.name === 'plate-1'));

export interface Tess { pos: Float32Array; normal: Float32Array; idx: Uint32Array; edges: Float32Array; faceStart: Uint32Array; faceZ: Float32Array }
/** Triangles (per-face vertices with the kernel's normals), and the B-rep's edge lines. Meshes are cached per shape and quality. */
const tessCache = new WeakMap<object, Map<string, Tess>>();
export function tessellate(shape: Shape, q: TessQuality): Tess {
  let m = tessCache.get(shape); if (!m) { m = new Map(); tessCache.set(shape, m); }
  const hit = m.get(q); if (hit) return hit;
  progress('Meshing the model', 0);
  let [tolerance, angularTolerance] = TOL[q];
  let me: any;   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (q === 'export') {
    // A dense relief (ribs, waves) meshed at the finest tolerance is millions of triangles: files of hundreds of MB that slicers
    // (Bambu Studio, Orca) cannot load. Mesh coarse to fine and keep the finest rung whose triangle count stays within budget;
    // triangles grow about 1 / tolerance, so the next rung is predicted from the last one and never built when it would not fit.
    for (let r = 0; r < EXPORT_LADDER.length; r++) {
      const [t, a] = EXPORT_LADDER[r];
      me = (shape as any).mesh({ tolerance: t, angularTolerance: a }); tolerance = t; angularTolerance = a;   // eslint-disable-line @typescript-eslint/no-explicit-any
      const n = me.triangles.length / 3;
      if (r + 1 < EXPORT_LADDER.length && n * (t / EXPORT_LADDER[r + 1][0]) > EXPORT_TRIANGLES) break;
    }
  } else me = (shape as any).mesh({ tolerance, angularTolerance });   // eslint-disable-line @typescript-eslint/no-explicit-any
  const ed = (shape as any).meshEdges({ tolerance, angularTolerance });   // eslint-disable-line @typescript-eslint/no-explicit-any
  const groups = me.faceGroups as { start: number; count: number }[], faceStart = new Uint32Array(groups.length + 1), faceZ = new Float32Array(groups.length);
  groups.forEach((g, i) => { faceStart[i] = g.start; let zmax = -Infinity; for (let t = g.start; t < g.start + g.count; t++) zmax = Math.max(zmax, me.vertices[me.triangles[t] * 3 + 2]); faceZ[i] = zmax; });
  faceStart[groups.length] = me.triangles.length;
  // B-rep edges, but only where they are visible creases or boundaries: an edge between two faces that continue smoothly
  // (one curve split into several pieces) is not drawn, so a smooth wall shows no seams.
  const lines = ed.lines as number[], eg = ed.edgeGroups as { start: number; count: number }[];
  const verts = me.vertices as number[], norms = me.normals as number[], cell = 0.4, grid = new Map<string, number[]>();
  const faceOfVert = new Int32Array(verts.length / 3);
  groups.forEach((g, fi) => { for (let t2 = g.start; t2 < g.start + g.count; t2++) faceOfVert[me.triangles[t2]] = fi; });
  for (let v = 0; v < verts.length / 3; v++) { const k = `${Math.floor(verts[v * 3] / cell)},${Math.floor(verts[v * 3 + 1] / cell)},${Math.floor(verts[v * 3 + 2] / cell)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push(v); }
  const crease = (px: number, py: number, pz: number): boolean => {
    const best = new Map<number, { d: number; v: number }>(), cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) for (const v of grid.get(`${cx + i},${cy + j},${cz + k}`) ?? []) {
      const d = Math.hypot(verts[v * 3] - px, verts[v * 3 + 1] - py, verts[v * 3 + 2] - pz), f = faceOfVert[v], cur = best.get(f);
      if (d < 0.35 && (!cur || d < cur.d)) best.set(f, { d, v });
    }
    const near = [...best.values()].sort((x, y) => x.d - y.d);
    if (near.length < 2) return true;                                   // boundary of a single face
    const a = near[0].v * 3, b = near[1].v * 3, dot = norms[a] * norms[b] + norms[a + 1] * norms[b + 1] + norms[a + 2] * norms[b + 2];
    return dot < Math.cos((12 * Math.PI) / 180);
  };
  const out: number[] = [];
  for (const g of eg) {
    const mid = g.start + (g.count >> 1);
    if (!crease(lines[mid * 3], lines[mid * 3 + 1], lines[mid * 3 + 2])) continue;
    for (let i = g.start; i + 1 < g.start + g.count; i++) out.push(lines[i * 3], lines[i * 3 + 1], lines[i * 3 + 2], lines[i * 3 + 3], lines[i * 3 + 4], lines[i * 3 + 5]);
  }
  const t: Tess = { pos: Float32Array.from(me.vertices), normal: Float32Array.from(me.normals), idx: Uint32Array.from(me.triangles), edges: Float32Array.from(out), faceStart, faceZ };
  m.set(q, t); return t;
}
void caseHeight;
export type { PlateReport };
