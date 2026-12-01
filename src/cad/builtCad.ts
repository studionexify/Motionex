// The Modeller's views and files for coasters, from the CAD kernel solids.
import type { Design } from '../workbench/design';
import { paintActive, triangleSlots, type PartRange } from '../workbench/paint';
import type { BuiltMesh, ExportScope, ExportSolid } from '../workbench/meshbuild';
import type { Kernel } from './kernel';
import { isStandPart } from '../workbench/fitting';
import { buildStandCad } from './standCad';
import { coasterSolids, scopeParts, scopePlates, tessellate, type CadPart, type CadSet, type TessQuality } from './coasterMesh';

interface Placed { name: string; pos: Float32Array; normal: Float32Array; idx: Uint32Array; edges: Float32Array; dx: number; dy: number }
const place = (t: ReturnType<typeof tessellate>, dx: number, dy: number, tris?: Uint32Array) => {
  const n = t.pos.length / 3, pos = new Float32Array(t.pos.length);
  for (let k = 0; k < n; k++) { pos[k * 3] = t.pos[k * 3] + dx; pos[k * 3 + 1] = t.pos[k * 3 + 1] + dy; pos[k * 3 + 2] = t.pos[k * 3 + 2]; }
  const edges = new Float32Array(t.edges.length);
  for (let k = 0; k < edges.length; k += 3) { edges[k] = t.edges[k] + dx; edges[k + 1] = t.edges[k + 1] + dy; edges[k + 2] = t.edges[k + 2]; }
  return { pos, edges, idx: tris ?? t.idx };
};

/** Parts as the paint rules know them: the case split into floor and wall by face height, plates as they are. */
function placed(d: Design, parts: CadPart[], q: TessQuality): Placed[] {
  const out: Placed[] = [], F = d.coaster!.floor;
  for (const p of parts) {
    const t = tessellate(p.shape, q), full = place(t, p.dx, p.dy);
    if (p.name !== 'case') { out.push({ name: p.name, pos: full.pos, normal: t.normal, idx: t.idx, edges: full.edges, dx: p.dx, dy: p.dy }); continue; }
    const floor: number[] = [], wall: number[] = [];
    for (let f = 0; f + 1 < t.faceStart.length; f++) (t.faceZ[f] <= F + 1e-6 ? floor : wall).push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1])));
    out.push({ name: 'case-floor', pos: full.pos, normal: t.normal, idx: Uint32Array.from(floor), edges: full.edges, dx: p.dx, dy: p.dy });
    out.push({ name: 'case-wall', pos: full.pos, normal: t.normal, idx: Uint32Array.from(wall), edges: new Float32Array(0), dx: p.dx, dy: p.dy });
  }
  return out;
}

/** null when this design's pattern has no exact CAD form yet (then the old tessellated path is used and the page says so). */
export function cadUnsupported(K: Kernel, d: Design): string | null { if (isStandPart(d)) return null; const set = coasterSolids(K, d, 1); return set.supported ? null : set.reason ?? 'pattern not supported yet'; }

export function cadBuiltMesh(K: Kernel, d: Design, q: TessQuality): BuiltMesh & { edges: Float32Array; cad: unknown } {
  if (isStandPart(d)) return { ...cadStandMesh(K, d, q), cad: {} };
  const set = coasterSolids(K, d, q === 'view' ? 1 : d.coaster!.count), pl = placed(d, set.parts, q);
  let nt = 0, ne = 0; for (const p of pl) { nt += p.idx.length / 3; ne += p.edges.length; }
  const position = new Float32Array(nt * 9), normal = new Float32Array(nt * 9), edges = new Float32Array(ne), ranges: PartRange[] = [];
  let o = 0, eo = 0, tri = 0;
  for (const p of pl) {
    const t0 = tri;
    for (let i = 0; i < p.idx.length; i++) { const v = p.idx[i] * 3; position.set(p.pos.subarray(v, v + 3), o); normal.set(p.normal.subarray(v, v + 3), o); o += 3; }
    tri += p.idx.length / 3; edges.set(p.edges, eo); eo += p.edges.length;
    ranges.push({ part: p.name, from: t0, to: tri, ox: p.dx, oy: p.dy });
  }
  return { position, normal, src: new Uint32Array(nt * 3), outer: { rows: 1, cols: 1, pos: new Float32Array(6) }, inner: { rows: 1, cols: 1 }, triangles: nt, ranges, edges, cad: set.reports };
}

/** Mesh-format export solids tessellated from the CAD solids: one watertight solid per part (the case's floor/wall split only drives colours). */
export function cadExportSolids(K: Kernel, d: Design, scope: ExportScope): ExportSolid[] {
  if (isStandPart(d)) return cadStandExportSolids(K, d);
  const set = coasterSolids(K, d, scopePlates(d, scope)), F = d.coaster!.floor;
  return scopeParts(set, scope).map((p) => {
    const t = tessellate(p.shape, 'export'), order: number[] = [];
    let nFloor = 0;
    if (p.name === 'case') {
      for (let f = 0; f + 1 < t.faceStart.length; f++) if (t.faceZ[f] <= F + 1e-6) order.push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1])));
      nFloor = order.length / 3;
      for (let f = 0; f + 1 < t.faceStart.length; f++) if (t.faceZ[f] > F + 1e-6) order.push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1])));
    } else order.push(...Array.from(t.idx));
    const soup = new Float32Array(order.length * 3);
    for (let i = 0; i < order.length; i++) { const v = order[i] * 3; soup[i * 3] = t.pos[v] + p.dx; soup[i * 3 + 1] = t.pos[v + 1] + p.dy; soup[i * 3 + 2] = t.pos[v + 2]; }
    const nTri = soup.length / 9;
    const ranges: PartRange[] = p.name === 'case'
      ? [{ part: 'case-floor', from: 0, to: nFloor, ox: p.dx, oy: p.dy }, { part: 'case-wall', from: nFloor, to: nTri, ox: p.dx, oy: p.dy }]
      : [{ part: p.name, from: 0, to: nTri, ox: p.dx, oy: p.dy }];
    return { name: p.name, part: p.name, soup, slots: paintActive(d) ? triangleSlots(d, soup, ranges) : undefined };
  });
}

/** STEP of the set: one solid per part, millimetres. */
export async function cadStepBytes(K: Kernel, d: Design, scope: ExportScope): Promise<Uint8Array> {
  if (isStandPart(d)) return cadStandStepBytes(K, d);
  const set = coasterSolids(K, d, scopePlates(d, scope)), keep = scopeParts(set, scope);
  const shapes = keep.map((p) => ({ shape: (p.dx || p.dy ? (p.shape as any).clone().translate(p.dx, p.dy, 0) : p.shape) as never, name: p.name }));   // eslint-disable-line @typescript-eslint/no-explicit-any
  const blob = (K as any).exportSTEP(shapes);   // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Uint8Array(await blob.arrayBuffer());
}
export type { CadSet };


// ── the stand of a table shade
type Shape = ReturnType<Kernel['makeBaseBox']>;
const standCache = new Map<string, Shape>();
function standSolid(K: Kernel, d: Design): Shape | null {
  const key = JSON.stringify({ ...d, name: '', paint: undefined, part: 'stand' });
  let s = standCache.get(key);
  if (!s) { const r = buildStandCad(K, d); if (!r) return null; s = r.solid; if (standCache.size > 2) standCache.delete(standCache.keys().next().value!); standCache.set(key, s); }
  return s;
}
export function cadStandMesh(K: Kernel, d: Design, q: TessQuality): BuiltMesh & { edges: Float32Array } {
  const s = standSolid(K, d); if (!s) throw new Error('no stand');
  const t = tessellate(s, q), n = t.idx.length, position = new Float32Array(n * 3), normal = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = t.idx[i] * 3; position.set(t.pos.subarray(v, v + 3), i * 3); normal.set(t.normal.subarray(v, v + 3), i * 3); }
  return { position, normal, src: new Uint32Array(n), outer: { rows: 1, cols: 1, pos: new Float32Array(6) }, inner: { rows: 1, cols: 1 }, triangles: n / 3, ranges: [{ part: 'stand', from: 0, to: n / 3, ox: 0, oy: 0 }], edges: Float32Array.from(t.edges) };
}
export function cadStandExportSolids(K: Kernel, d: Design): ExportSolid[] {
  const s = standSolid(K, d); if (!s) return [];
  const t = tessellate(s, 'export'), soup = new Float32Array(t.idx.length * 3);
  for (let i = 0; i < t.idx.length; i++) { const v = t.idx[i] * 3; soup[i * 3] = t.pos[v]; soup[i * 3 + 1] = t.pos[v + 1]; soup[i * 3 + 2] = t.pos[v + 2]; }
  return [{ name: 'stand', part: 'stand', soup, slots: paintActive(d) ? triangleSlots(d, soup, [{ part: 'stand', from: 0, to: soup.length / 9, ox: 0, oy: 0 }]) : undefined }];
}
export async function cadStandStepBytes(K: Kernel, d: Design): Promise<Uint8Array> {
  const s = standSolid(K, d)!;
  const blob = (K as any).exportSTEP([{ shape: s, name: 'stand' }]);   // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Uint8Array(await blob.arrayBuffer());
}
/** Parts the kernel builds exactly: coaster sets and table-shade stands. */
export const cadFamily = (d: Design) => (d.family === 'coaster' && !!d.coaster) || isStandPart(d);

// ── the vase family (vase, pendant, shade, bowl): the NURBS B-rep is read into the kernel, so the view, the mesh exports and the
// STEP all come from one solid and the view draws its true edges
import { writeStep } from '../io/step';
import { cadSolids } from '../workbench/cadbuild';
import { progress } from './progress';

const revolvedCache = new Map<string, Shape[]>();
/** The solids of a revolved part as kernel shapes (the B-rep written to STEP and read back, which also proves the file is valid). */
async function revolvedShapes(K: Kernel, d: Design): Promise<Shape[]> {
  const key = JSON.stringify({ ...d, name: '', paint: undefined });
  const hit = revolvedCache.get(key); if (hit) return hit;
  progress('Fitting surfaces', 0);
  const solids = cadSolids(d);
  progress('Building the solid', 0);
  const bytes = writeStep(solids, 'part');
  const shape = await (K as any).importSTEP(new Blob([bytes as BlobPart]));   // eslint-disable-line @typescript-eslint/no-explicit-any
  const list = ((shape as any).solids as Shape[] | undefined)?.length ? ((shape as any).solids as Shape[]) : [shape as Shape];   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (revolvedCache.size > 2) revolvedCache.delete(revolvedCache.keys().next().value!);
  revolvedCache.set(key, list);
  return list;
}
export async function cadRevolvedMesh(K: Kernel, d: Design, q: TessQuality): Promise<BuiltMesh & { edges: Float32Array; cad: unknown }> {
  const shapes = await revolvedShapes(K, d);
  progress('Meshing the model', 0);
  const ts = shapes.map((s) => tessellate(s, q));
  let n = 0, ne = 0; for (const t of ts) { n += t.idx.length; ne += t.edges.length; }
  const position = new Float32Array(n * 3), normal = new Float32Array(n * 3), edges = new Float32Array(ne);
  let o = 0, eo = 0;
  for (const t of ts) { for (let i = 0; i < t.idx.length; i++) { const v = t.idx[i] * 3; position.set(t.pos.subarray(v, v + 3), o); normal.set(t.normal.subarray(v, v + 3), o); o += 3; } edges.set(t.edges, eo); eo += t.edges.length; }
  return { position, normal, src: new Uint32Array(n), outer: { rows: 1, cols: 1, pos: new Float32Array(6) }, inner: { rows: 1, cols: 1 }, triangles: n / 3, ranges: [{ part: 'piece', from: 0, to: n / 3, ox: 0, oy: 0 }], edges, cad: {} };
}
export async function cadRevolvedExportSolids(K: Kernel, d: Design): Promise<ExportSolid[]> {
  const shapes = await revolvedShapes(K, d);
  progress('Meshing the model', 0);
  return shapes.map((s, i) => {
    const t = tessellate(s, 'export'), soup = new Float32Array(t.idx.length * 3);
    for (let k = 0; k < t.idx.length; k++) { const v = t.idx[k] * 3; soup[k * 3] = t.pos[v]; soup[k * 3 + 1] = t.pos[v + 1]; soup[k * 3 + 2] = t.pos[v + 2]; }
    const part = i === 0 ? 'piece' : 'seat';
    return { name: i === 0 ? (d.name || 'piece') : `${d.name || 'piece'}-seat`, part, soup, slots: paintActive(d) ? triangleSlots(d, soup, [{ part: 'piece', from: 0, to: soup.length / 9, ox: 0, oy: 0 }]) : undefined };
  });
}
export const isRevolved = (d: Design) => !((d.family === 'coaster' && !!d.coaster) || isStandPart(d));
