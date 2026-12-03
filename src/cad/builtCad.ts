// The Modeller's views and files for coasters, from the CAD kernel solids.
import type { Design } from '../workbench/design';
import { stepCuts, stepPaint, type PartRange } from '../workbench/paint';
import { refineForExport } from '../workbench/paintrefine';
import type { BuiltMesh, ExportScope, ExportSolid } from '../workbench/meshbuild';
import type { Kernel } from './kernel';
type Shape = ReturnType<Kernel['makeBaseBox']>;
import { coasterSolids, scopeParts, scopePlates, tessellate, type CadPart, type CadSet, type ExportDetail, type TessQuality } from './coasterMesh';

interface Placed { name: string; pos: Float32Array; normal: Float32Array; idx: Uint32Array; edges: Float32Array; dx: number; dy: number; faces: Uint32Array }
/** B-rep face ids of a coaster part: the case's faces from 0, plate n's from n × 1 000 000 (face order is the kernel's, the same at any mesh detail). */
const partBase = (name: string) => (name.startsWith('case') ? 0 : (Number(/\d+$/.exec(name)?.[0]) || 0) * 1_000_000);
/** Face id of every triangle of a tessellation, in the given triangle order (default: the tessellation's own). */
function faceOf(t: ReturnType<typeof tessellate>, base: number, faces?: number[]): Uint32Array {
  const all = new Uint32Array(t.idx.length / 3); faceIdsInto(t, base, all, 0);
  if (!faces) return all;
  const out: number[] = []; for (const f of faces) for (let k = t.faceStart[f]; k < t.faceStart[f + 1]; k += 3) out.push(base + f);
  return Uint32Array.from(out);
}
const place = (t: ReturnType<typeof tessellate>, dx: number, dy: number, tris?: Uint32Array) => {
  const n = t.pos.length / 3, pos = new Float32Array(t.pos.length);
  for (let k = 0; k < n; k++) { pos[k * 3] = t.pos[k * 3] + dx; pos[k * 3 + 1] = t.pos[k * 3 + 1] + dy; pos[k * 3 + 2] = t.pos[k * 3 + 2]; }
  const edges = new Float32Array(t.edges.length);
  for (let k = 0; k < edges.length; k += 3) { edges[k] = t.edges[k] + dx; edges[k + 1] = t.edges[k + 1] + dy; edges[k + 2] = t.edges[k + 2]; }
  return { pos, edges, idx: tris ?? t.idx };
};

/** Parts as the paint rules know them: the case split into floor and wall by face height, plates as they are. */
function placed(d: Design, parts: CadPart[], q: TessQuality): Placed[] {
  const out: Placed[] = [], F = d.coaster?.floor ?? 0;
  for (const p of parts) {
    const t = tessellate(p.shape, q), full = place(t, p.dx, p.dy);
    const base = partBase(p.name);
    if (p.name !== 'case') { out.push({ name: p.name, pos: full.pos, normal: t.normal, idx: t.idx, edges: full.edges, dx: p.dx, dy: p.dy, faces: faceOf(t, base) }); continue; }
    const floor: number[] = [], wall: number[] = [], fF: number[] = [], fW: number[] = [];
    for (let f = 0; f + 1 < t.faceStart.length; f++) { const lo = t.faceZ[f] <= F + 1e-6; (lo ? floor : wall).push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1]))); (lo ? fF : fW).push(f); }
    out.push({ name: 'case-floor', pos: full.pos, normal: t.normal, idx: Uint32Array.from(floor), edges: full.edges, dx: p.dx, dy: p.dy, faces: faceOf(t, base, fF) });
    out.push({ name: 'case-wall', pos: full.pos, normal: t.normal, idx: Uint32Array.from(wall), edges: new Float32Array(0), dx: p.dx, dy: p.dy, faces: faceOf(t, base, fW) });
  }
  return out;
}

/** null when this design's pattern has no exact CAD form yet (then the old tessellated path is used and the page says so). */
export function cadUnsupported(K: Kernel, d: Design): string | null { const set = coasterSolids(K, d, 1); return set.supported ? null : set.reason ?? 'pattern not supported yet'; }

export function cadBuiltMesh(K: Kernel, d: Design, q: TessQuality): BuiltMesh & { edges: Float32Array; cad: unknown } {
  const set = coasterSolids(K, d, q === 'view' ? 1 : d.coaster?.count ?? 1), pl = placed(d, set.parts, q);
  let nt = 0, ne = 0; for (const p of pl) { nt += p.idx.length / 3; ne += p.edges.length; }
  const position = new Float32Array(nt * 9), normal = new Float32Array(nt * 9), edges = new Float32Array(ne), ranges: PartRange[] = [], faceIds = new Uint32Array(nt);
  let o = 0, eo = 0, tri = 0;
  for (const p of pl) {
    const t0 = tri;
    for (let i = 0; i < p.idx.length; i++) { const v = p.idx[i] * 3; position.set(p.pos.subarray(v, v + 3), o); normal.set(p.normal.subarray(v, v + 3), o); o += 3; }
    faceIds.set(p.faces, tri); tri += p.idx.length / 3; edges.set(p.edges, eo); eo += p.edges.length;
    ranges.push({ part: p.name, from: t0, to: tri, ox: p.dx, oy: p.dy });
  }
  return { position, normal, src: new Uint32Array(nt * 3), outer: { rows: 1, cols: 1, pos: new Float32Array(6) }, inner: { rows: 1, cols: 1 }, triangles: nt, ranges, faceIds, edges, cad: set.reports };
}

/** Mesh-format export solids tessellated from the CAD solids: one watertight solid per part (the case's floor/wall split only drives colours). */
export function cadExportSolids(K: Kernel, d: Design, scope: ExportScope, detail: ExportDetail = 'standard'): ExportSolid[] {
  const set = coasterSolids(K, d, scopePlates(d, scope)), F = d.coaster?.floor ?? 0;
  return scopeParts(set, scope).map((p) => {
    const t = tessellate(p.shape, 'export', detail), order: number[] = [], fo: number[] = [];
    let nFloor = 0;
    if (p.name === 'case') {
      for (let f = 0; f + 1 < t.faceStart.length; f++) if (t.faceZ[f] <= F + 1e-6) { order.push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1]))); fo.push(f); }
      nFloor = order.length / 3;
      for (let f = 0; f + 1 < t.faceStart.length; f++) if (t.faceZ[f] > F + 1e-6) { order.push(...Array.from(t.idx.subarray(t.faceStart[f], t.faceStart[f + 1]))); fo.push(f); }
    } else order.push(...Array.from(t.idx));
    const soup = new Float32Array(order.length * 3);
    for (let i = 0; i < order.length; i++) { const v = order[i] * 3; soup[i * 3] = t.pos[v] + p.dx; soup[i * 3 + 1] = t.pos[v + 1] + p.dy; soup[i * 3 + 2] = t.pos[v + 2]; }
    const nTri = soup.length / 9;
    const ranges: PartRange[] = p.name === 'case'
      ? [{ part: 'case-floor', from: 0, to: nFloor, ox: p.dx, oy: p.dy }, { part: 'case-wall', from: nFloor, to: nTri, ox: p.dx, oy: p.dy }]
      : [{ part: p.name, from: 0, to: nTri, ox: p.dx, oy: p.dy }];
    const pt = refineForExport(d, soup, ranges, faceOf(t, partBase(p.name), p.name === 'case' ? fo : undefined));
    return { name: p.name, part: p.name, soup: pt.soup, slots: pt.slots };
  });
}

/** The kernel takes colours as linear light and writes them to the file as sRGB, so the hex is turned to linear first: the file then holds the colour as picked. */
const linearHex = (hex: string) => '#' + [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return Math.round((v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 255).toString(16).padStart(2, '0'); }).join('');
/** STEP of the set: one solid per part, millimetres. */
export async function cadStepBytes(K: Kernel, d: Design, scope: ExportScope): Promise<Uint8Array> {
  const set = coasterSolids(K, d, scopePlates(d, scope)), keep = scopeParts(set, scope);
  const sp = stepPaint(d), shapes = keep.map((p) => ({ shape: (p.dx || p.dy ? (p.shape as any).clone().translate(p.dx, p.dy, 0) : p.shape) as never, name: p.name, ...(sp ? { color: linearHex(sp.palette[sp.slotOf({ name: p.name, part: p.name, faces: [] }, { tag: undefined } as never) - 1] ?? sp.palette[0]) } : {}) }));   // eslint-disable-line @typescript-eslint/no-explicit-any
  const blob = (K as any).exportSTEP(shapes);   // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Uint8Array(await blob.arrayBuffer());
}
export type { CadSet };


/** Parts the kernel builds exactly: coaster sets and keychains. */
export const cadFamily = (d: Design) => (d.family === 'coaster' && !!d.coaster) || (d.family === 'keychain' && !!d.keychain);

// ── the vase family (vase, pendant, shade, bowl): the NURBS B-rep is read into the kernel, so the view, the mesh exports and the
// STEP all come from one solid and the view draws its true edges
import { writeStep } from '../io/step';
import { cadSolids } from '../workbench/cadbuild';
import { progress } from './progress';

const revolvedCache = new Map<string, { list: Shape[]; solids: ReturnType<typeof cadSolids> }>();
/** The solids of a revolved part as kernel shapes (the B-rep written to STEP and read back, which also proves the file is valid). */
async function revolvedShapes(K: Kernel, d: Design): Promise<Shape[]> {
  const key = JSON.stringify({ ...d, name: '', paint: undefined });
  const hit = revolvedCache.get(key); if (hit) return hit.list;
  progress('Fitting surfaces', 0);
  const solids = cadSolids(d);
  progress('Building the solid', 0);
  const bytes = writeStep(solids, 'part');
  const shape = await (K as any).importSTEP(new Blob([bytes as BlobPart]));   // eslint-disable-line @typescript-eslint/no-explicit-any
  const list = ((shape as any).solids as Shape[] | undefined)?.length ? ((shape as any).solids as Shape[]) : [shape as Shape];   // eslint-disable-line @typescript-eslint/no-explicit-any
  if (revolvedCache.size > 2) revolvedCache.delete(revolvedCache.keys().next().value!);
  revolvedCache.set(key, { list, solids });
  return list;
}
/** STEP of a vase-family piece from the solids already built for the view: nothing is fitted or built a second time. */
export async function cadRevolvedStepBytes(K: Kernel, d: Design, base: string): Promise<Uint8Array> {
  const sp = stepPaint(d);
  if (sp && stepCuts(d)) { progress('Fitting surfaces', 0); return writeStep(cadSolids(d, 'all', undefined, true), base, sp); }   // cut along bands and stripes for the file only: the view's cached solids stay uncut
  await revolvedShapes(K, d);
  const hit = revolvedCache.get(JSON.stringify({ ...d, name: '', paint: undefined }))!;
  return writeStep(hit.solids, base, sp);
}
export async function cadRevolvedMesh(K: Kernel, d: Design, q: TessQuality): Promise<BuiltMesh & { edges: Float32Array; cad: unknown }> {
  const shapes = await revolvedShapes(K, d);
  progress('Meshing the model', 0);
  const ts = shapes.map((s) => tessellate(s, q)), faceIds = new Uint32Array(ts.reduce((a, t) => a + t.idx.length / 3, 0));
  { let o = 0, base = 0; for (const t of ts) { o = faceIdsInto(t, base, faceIds, o); base += t.faceStart.length - 1; } }
  let n = 0, ne = 0; for (const t of ts) { n += t.idx.length; ne += t.edges.length; }
  const position = new Float32Array(n * 3), normal = new Float32Array(n * 3), edges = new Float32Array(ne);
  let o = 0, eo = 0;
  for (const t of ts) { for (let i = 0; i < t.idx.length; i++) { const v = t.idx[i] * 3; position.set(t.pos.subarray(v, v + 3), o); normal.set(t.normal.subarray(v, v + 3), o); o += 3; } edges.set(t.edges, eo); eo += t.edges.length; }
  return { position, normal, src: new Uint32Array(n), outer: { rows: 1, cols: 1, pos: new Float32Array(6) }, inner: { rows: 1, cols: 1 }, triangles: n / 3, ranges: [{ part: 'piece', from: 0, to: n / 3, ox: 0, oy: 0 }], edges, cad: {}, faceIds };
}
/** Write the B-rep face id (base + face number) of every triangle of a tessellation into `out` from `o`; returns the next free slot. */
function faceIdsInto(t: ReturnType<typeof tessellate>, base: number, out: Uint32Array, o: number): number {
  for (let f = 0; f + 1 < t.faceStart.length; f++) for (let k = t.faceStart[f]; k < t.faceStart[f + 1]; k += 3) out[o++] = base + f;
  return o;
}
export async function cadRevolvedExportSolids(K: Kernel, d: Design, detail: ExportDetail = 'standard'): Promise<ExportSolid[]> {
  const shapes = await revolvedShapes(K, d);
  progress('Meshing the model', 0);
  let faceBase = 0;
  return shapes.map((s, i) => {
    const t = tessellate(s, 'export', detail), soup = new Float32Array(t.idx.length * 3), faceIds = new Uint32Array(t.idx.length / 3), base = faceBase; faceIdsInto(t, base, faceIds, 0); faceBase += t.faceStart.length - 1;
    for (let k = 0; k < t.idx.length; k++) { const v = t.idx[k] * 3; soup[k * 3] = t.pos[v]; soup[k * 3 + 1] = t.pos[v + 1]; soup[k * 3 + 2] = t.pos[v + 2]; }
    const part = i === 0 ? 'piece' : 'seat';
    const pt = refineForExport(d, soup, [{ part: 'piece', from: 0, to: soup.length / 9, ox: 0, oy: 0 }], faceIds);
    return { name: i === 0 ? (d.name || 'piece') : `${d.name || 'piece'}-seat`, part, soup: pt.soup, slots: pt.slots };
  });
}
export const isRevolved = (d: Design) => !(d.family === 'coaster' && !!d.coaster) && d.family !== 'keychain';
