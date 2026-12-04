// Mesh writers for the Modeller (the CAD writer is step.ts): STL (binary / ASCII), 3MF, OBJ, PLY and AMF from named triangle soups
// (9 floats per triangle, mm, z up). Indexed formats weld vertices first, so shared corners are one vertex.
import JSZip from 'jszip';

export interface Solid {
  name: string; soup: Float32Array;
  /** Printed part ('piece', 'stand', 'plate-2'…), used to name the part in 3MF files. */
  part?: string;
  /** Palette slot (1-based) of every triangle when the piece is painted. */
  slots?: Uint8Array;
}
/** Filament colours of a painted piece: palette[slot - 1] as '#rrggbb'. */
export interface ModelColours { palette: string[] }
export type MeshFormat = 'stl' | 'stl-ascii' | '3mf' | 'obj' | 'ply' | 'amf' | 'glb' | 'dae' | 'fbx';
/** CAD formats hold exact surfaces (B-rep), written from the CAD model, never from triangles. */
export type CadFormat = 'step' | 'stpz';
export type ModelFormat = MeshFormat | CadFormat;
export const isCadFormat = (f: ModelFormat): f is CadFormat => f === 'step' || f === 'stpz';
export const FORMATS: { id: ModelFormat; label: string; ext: string; hint: string; kind: 'cad' | 'mesh' }[] = [
  { id: 'stpz', label: 'STEP (gzip)', ext: 'stpZ', kind: 'cad', hint: 'The same STEP file, gzip-compressed (about a fifth of the size: a rippled vase goes from about 10 MB to 2 MB). Opens in FreeCAD and the tools that read .stpZ; otherwise unzip it to get the .step.' },
  { id: 'step', label: 'STEP', ext: 'step', kind: 'cad', hint: 'CAD solid with exact surfaces and edges, in millimetres. Opens in Fusion, SolidWorks, FreeCAD, Onshape, Rhino. Walls are NURBS surfaces fitted to the design.' },
  { id: 'stl', label: 'STL', ext: 'stl', kind: 'mesh', hint: 'Works everywhere. One mesh, no units or names.' },
  { id: '3mf', label: '3MF', ext: '3mf', kind: 'mesh', hint: 'Modern slicer format: millimetre units, each part of a set is its own object.' },
  { id: 'obj', label: 'OBJ', ext: 'obj', kind: 'mesh', hint: 'Plain text mesh, one named group per part. Opens in any 3D or CAD tool.' },
  { id: 'ply', label: 'PLY', ext: 'ply', kind: 'mesh', hint: 'Binary mesh for scanning and mesh tools.' },
  { id: 'amf', label: 'AMF', ext: 'amf', kind: 'mesh', hint: 'Additive Manufacturing File: millimetre units, one object per part.' },
  { id: 'glb', label: 'GLB', ext: 'glb', kind: 'mesh', hint: 'glTF binary with colours (one material per paint colour), in metres, Y up. Opens in Blender, Windows 3D Viewer, web viewers, Unity and Unreal.' },
  { id: 'dae', label: 'DAE', ext: 'dae', kind: 'mesh', hint: 'COLLADA with colours and millimetre units, Z up. Opens in SketchUp, Blender, Fusion and most 3D tools.' },
  { id: 'fbx', label: 'FBX', ext: 'fbx', kind: 'mesh', hint: 'Autodesk FBX (binary 7.4) with colours, millimetre units, Z up. Opens in Blender, Maya, 3ds Max, Unity, Unreal, Fusion and SketchUp Pro.' },
  { id: 'stl-ascii', label: 'STL (text)', ext: 'stl', kind: 'mesh', hint: 'Human-readable STL. Large files.' },
];
export interface Welded { verts: Float32Array; tris: Uint32Array; /** slot per kept triangle */ slots?: Uint8Array }

/** Corner ids of a triangle soup: corners at the same point (within 0.1 µm) share an id. Typed arrays only: a string-keyed Map ran out of memory at a few million corners. */
export function weldIds(soup: Float32Array): { ids: Uint32Array; verts: Float32Array } {
  const n = soup.length / 3, Q = 1e4;
  let cap = 16; while (cap < n * 2) cap *= 2;
  const mask = cap - 1, table = new Int32Array(cap).fill(-1), ids = new Uint32Array(n), q = new Int32Array(n * 3), out = new Float32Array(n * 3);
  let nu = 0;
  for (let k = 0; k < n; k++) {
    const x = soup[k * 3], y = soup[k * 3 + 1], z = soup[k * 3 + 2], qx = Math.round(x * Q), qy = Math.round(y * Q), qz = Math.round(z * Q);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask, id = table[h];
    while (id !== -1 && (q[id * 3] !== qx || q[id * 3 + 1] !== qy || q[id * 3 + 2] !== qz)) { h = (h + 1) & mask; id = table[h]; }
    if (id === -1) { id = nu++; table[h] = id; q[id * 3] = qx; q[id * 3 + 1] = qy; q[id * 3 + 2] = qz; out[id * 3] = x; out[id * 3 + 1] = y; out[id * 3 + 2] = z; }
    ids[k] = id;
  }
  return { ids, verts: out.slice(0, nu * 3) };
}

/** Merge corners that sit at the same point (within 0.1 µm) and drop zero-area triangles. */
export function weld(soup: Float32Array, slots?: Uint8Array): Welded {
  const { ids, verts } = weldIds(soup), n = ids.length;
  const tris = new Uint32Array(n), keep = slots ? new Uint8Array(n / 3) : undefined;
  let nt = 0;
  for (let t = 0; t < n; t += 3) { const a = ids[t], b = ids[t + 1], c = ids[t + 2]; if (a !== b && b !== c && a !== c) { tris[nt * 3] = a; tris[nt * 3 + 1] = b; tris[nt * 3 + 2] = c; if (keep) keep[nt] = slots![t / 3]; nt++; } }
  return { verts, tris: tris.slice(0, nt * 3), slots: keep?.slice(0, nt) };
}

/** Edges used by only one triangle (open boundary) and edges used by more than two (non-manifold). */
export function edgeReport(w: Welded): { open: number; nonManifold: number } {
  const e = new Map<number, number>(), nv = w.verts.length / 3;
  const add = (a: number, b: number) => { const k = a < b ? a * nv + b : b * nv + a; e.set(k, (e.get(k) ?? 0) + 1); };
  for (let t = 0; t < w.tris.length; t += 3) { add(w.tris[t], w.tris[t + 1]); add(w.tris[t + 1], w.tris[t + 2]); add(w.tris[t + 2], w.tris[t]); }
  let open = 0, nonManifold = 0;
  for (const c of e.values()) { if (c === 1) open++; else if (c > 2) nonManifold++; }
  return { open, nonManifold };
}

const num = (v: number) => (Math.round(v * 1e5) / 1e5).toString();
const enc = new TextEncoder();
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const merged = (solids: Solid[]): Float32Array => {
  if (solids.length === 1) return solids[0].soup;
  const out = new Float32Array(solids.reduce((a, s) => a + s.soup.length, 0)); let o = 0;
  for (const s of solids) { out.set(s.soup, o); o += s.soup.length; }
  return out;
};
const normal = (p: ArrayLike<number>, k: number): [number, number, number] => {
  const ux = p[k + 3] - p[k], uy = p[k + 4] - p[k + 1], uz = p[k + 5] - p[k + 2], wx = p[k + 6] - p[k], wy = p[k + 7] - p[k + 1], wz = p[k + 8] - p[k + 2];
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
};

export function stlBinary(soup: Float32Array): Uint8Array {
  const n = soup.length / 9, buf = new ArrayBuffer(84 + n * 50), v = new DataView(buf);
  enc.encodeInto('Modeller', new Uint8Array(buf, 0, 80));
  v.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const k = t * 9, nn = normal(soup, k);
    for (let i = 0; i < 3; i++) { v.setFloat32(o, nn[i], true); o += 4; }
    for (let i = 0; i < 9; i++) { v.setFloat32(o, soup[k + i], true); o += 4; }
    o += 2;
  }
  return new Uint8Array(buf);
}
export function stlAscii(solids: Solid[]): Uint8Array {
  const parts: string[] = [];
  for (const s of solids) {
    parts.push(`solid ${s.name.replace(/\s+/g, '_')}\n`);
    for (let k = 0; k < s.soup.length; k += 9) {
      const n = normal(s.soup, k);
      parts.push(`facet normal ${n.map(num).join(' ')}\n outer loop\n`);
      for (let i = 0; i < 3; i++) parts.push(`  vertex ${num(s.soup[k + i * 3])} ${num(s.soup[k + i * 3 + 1])} ${num(s.soup[k + i * 3 + 2])}\n`);
      parts.push(' endloop\nendfacet\n');
    }
    parts.push(`endsolid ${s.name.replace(/\s+/g, '_')}\n`);
  }
  return enc.encode(parts.join(''));
}

/** Is any triangle of the piece painted a colour other than the body's (slot 1)? */
const isPainted = (solids: Solid[], colours?: ModelColours) => !!colours && solids.some((s) => s.slots?.some((v) => v > 1));
const rgb = (h: string): [number, number, number] => { const x = hex6(h).slice(1); return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)) as [number, number, number]; };
const slotColour = (colours: ModelColours | undefined, slot: number) => rgb(colours?.palette[slot - 1] ?? colours?.palette[0] ?? '#ece6dc');
/** Triangle start offsets (into `tris`) of a welded solid, grouped by palette slot. */
function bySlot(w: Welded): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (let t = 0; t < w.tris.length; t += 3) { const k = w.slots?.[t / 3] ?? 1, l = m.get(k); if (l) l.push(t); else m.set(k, [t]); }
  return m;
}

export function obj(solids: Solid[], title: string, colours?: ModelColours): Uint8Array {
  const painted = isPainted(solids, colours);
  const out: string[] = [`# ${title}\n# Modeller · units: millimetres · y up (turned from the design's z up)\n`];
  if (painted) out.push(`mtllib ${title}.mtl\n`);
  let base = 1;
  for (const s of solids) {
    const w = weld(s.soup, painted ? s.slots : undefined);
    out.push(`o ${s.name.replace(/\s+/g, '_')}\n`);
    for (let i = 0; i < w.verts.length; i += 3) out.push(`v ${num(w.verts[i])} ${num(w.verts[i + 2])} ${num(-w.verts[i + 1])}\n`);   // OBJ readers assume Y up (Blender, Fusion, Maya, Unity): the design's z up is turned to it
    for (const [slot, list] of bySlot(w)) {
      if (painted) out.push(`usemtl colour_${slot}\n`);
      for (const t of list) out.push(`f ${w.tris[t] + base} ${w.tris[t + 1] + base} ${w.tris[t + 2] + base}\n`);
    }
    base += w.verts.length / 3;
  }
  return enc.encode(out.join(''));
}
/** The .mtl that goes with a painted OBJ: one diffuse colour per palette slot used. */
export function mtl(solids: Solid[], colours: ModelColours): Uint8Array {
  const used = new Set<number>([1]); for (const s of solids) s.slots?.forEach((v) => used.add(v));
  return enc.encode([...used].sort((a, b) => a - b).map((k) => { const [r, g, b] = slotColour(colours, k).map((v) => num(v / 255)); return `newmtl colour_${k}\nKd ${r} ${g} ${b}\nKa 0 0 0\nKs 0.1 0.1 0.1\nNs 20\nd 1\n`; }).join('\n'));
}

export function ply(solids: Solid[], colours?: ModelColours): Uint8Array {
  const painted = isPainted(solids, colours);
  let slots: Uint8Array | undefined;
  if (painted) { slots = new Uint8Array(solids.reduce((a, s) => a + s.soup.length / 9, 0)).fill(1); let o = 0; for (const s of solids) { if (s.slots) slots.set(s.slots, o); o += s.soup.length / 9; } }
  const w = weld(merged(solids), slots), nv = w.verts.length / 3, nt = w.tris.length / 3, fb = painted ? 16 : 13;
  const head = enc.encode(`ply\nformat binary_little_endian 1.0\ncomment Modeller, millimetres, z up\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nelement face ${nt}\nproperty list uchar uint vertex_indices\n${painted ? 'property uchar red\nproperty uchar green\nproperty uchar blue\n' : ''}end_header\n`);
  const buf = new ArrayBuffer(head.length + nv * 12 + nt * fb), v = new DataView(buf);
  new Uint8Array(buf).set(head);
  let o = head.length;
  for (let i = 0; i < w.verts.length; i++) { v.setFloat32(o, w.verts[i], true); o += 4; }
  for (let t = 0; t < w.tris.length; t += 3) {
    v.setUint8(o++, 3); for (let i = 0; i < 3; i++) { v.setUint32(o, w.tris[t + i], true); o += 4; }
    if (painted) for (const c of slotColour(colours, w.slots![t / 3])) v.setUint8(o++, c);
  }
  return new Uint8Array(buf);
}

export function amf(solids: Solid[], title: string): Uint8Array {
  const out: string[] = [`<?xml version="1.0" encoding="UTF-8"?>\n<amf unit="millimeter" version="1.1">\n <metadata type="name">${esc(title)}</metadata>\n`];
  solids.forEach((s, id) => {
    const w = weld(s.soup);
    out.push(` <object id="${id}">\n  <metadata type="name">${esc(s.name)}</metadata>\n  <mesh>\n   <vertices>\n`);
    for (let i = 0; i < w.verts.length; i += 3) out.push(`    <vertex><coordinates><x>${num(w.verts[i])}</x><y>${num(w.verts[i + 1])}</y><z>${num(w.verts[i + 2])}</z></coordinates></vertex>\n`);
    out.push('   </vertices>\n   <volume>\n');
    for (let t = 0; t < w.tris.length; t += 3) out.push(`    <triangle><v1>${w.tris[t]}</v1><v2>${w.tris[t + 1]}</v2><v3>${w.tris[t + 2]}</v3></triangle>\n`);
    out.push('   </volume>\n  </mesh>\n </object>\n');
  });
  out.push('</amf>\n');
  return enc.encode(out.join(''));
}

/** AMF as the standard's zip-compressed form (an archive holding the .amf): the plain XML of a vase was 74 MB, about 10 MB zipped. */
const zipAmf = (xml: Uint8Array, base: string) => new JSZip().file(`${base}.amf`, xml).generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });

/** Bambu / Orca / Prusa code of a whole triangle painted with filament `e` (1-based): state 1 = "4", 2 = "8", then "<n>C". */
export function paintCode(e: number): string {
  if (e <= 1) return '';
  if (e === 2) return '8';
  return `${(e - 3).toString(16).toUpperCase()}C`;
}
const hex6 = (h: string) => `#${h.replace('#', '').toUpperCase().padStart(6, '0').slice(0, 6)}`;
const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const BAMBU_VERSION = '01.09.00.00';
const MODEL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

function meshXml(w: Welded, painted: boolean): string {
  const out: string[] = ['<mesh><vertices>'];
  for (let k = 0; k < w.verts.length; k += 3) out.push(`<vertex x="${num(w.verts[k])}" y="${num(w.verts[k + 1])}" z="${num(w.verts[k + 2])}"/>`);
  out.push('</vertices><triangles>');
  for (let t = 0; t < w.tris.length; t += 3) {
    const slot = painted && w.slots ? w.slots[t / 3] : 1, pc = paintCode(slot);
    out.push(`<triangle v1="${w.tris[t]}" v2="${w.tris[t + 1]}" v3="${w.tris[t + 2]}"${painted ? ` pid="1" p1="${slot - 1}"` : ''}${pc ? ` paint_color="${pc}"` : ''}/>`);
  }
  out.push('</triangles></mesh>');
  return out.join('\n');
}

/** Lays pieces out on 256 mm square plates (Bambu's common bed). Pieces whose footprints overlap (a case's floor and wall) stay together;
 *  shelves fill left to right, and a piece that no longer fits starts the next plate. Plates sit side by side 1.2 beds apart, as in
 *  Bambu Studio's multi-plate view. Returns each solid's XY move and its plate (0-based). */
export function layoutPlates(solids: Solid[], bed = 256, gap = 8): { move: [number, number][]; plate: number[]; count: number } {
  const box = solids.map((s) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let k = 0; k < s.soup.length; k += 3) { a = Math.min(a, s.soup[k]); c = Math.max(c, s.soup[k]); b = Math.min(b, s.soup[k + 1]); d = Math.max(d, s.soup[k + 1]); } return [a, b, c, d]; });
  const root = solids.map((_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) if (box[i][0] < box[j][2] && box[j][0] < box[i][2] && box[i][1] < box[j][3] && box[j][1] < box[i][3]) root[find(j)] = find(i);
  const groups = new Map<number, number[]>(); solids.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  const cl = [...groups.values()].map((ids) => { const b = [Math.min(...ids.map((i) => box[i][0])), Math.min(...ids.map((i) => box[i][1])), Math.max(...ids.map((i) => box[i][2])), Math.max(...ids.map((i) => box[i][3]))]; return { ids, b, w: b[2] - b[0], h: b[3] - b[1], plate: 0, x: 0, y: 0 }; });
  const usable = bed - 2 * gap; let plate = 0, cx = 0, cy = 0, rowH = 0;
  for (const c of [...cl].sort((p, q) => p.w * p.h - q.w * q.h)) {   // smallest first: a set of identical plates lands together, its larger case after
    if (cx > 0 && cx + c.w > usable) { cy += rowH + gap; cx = 0; rowH = 0; }
    if (cy > 0 && cy + c.h > usable) { plate++; cx = 0; cy = 0; rowH = 0; }
    Object.assign(c, { plate, x: cx, y: cy }); cx += c.w + gap; rowH = Math.max(rowH, c.h);
  }
  const count = plate + 1, cols = Math.ceil(Math.sqrt(count)), move: [number, number][] = [], plateOf: number[] = [];
  for (let p = 0; p < count; p++) {
    const on = cl.filter((c) => c.plate === p), w = Math.max(...on.map((c) => c.x + c.w)), h = Math.max(...on.map((c) => c.y + c.h));
    const ox = (p % cols) * bed * 1.2 + (bed - w) / 2, oy = -Math.floor(p / cols) * bed * 1.2 + (bed - h) / 2;
    for (const c of on) for (const i of c.ids) { move[i] = [ox + c.x - c.b[0], oy + c.y - c.b[1]]; plateOf[i] = p; }
  }
  return { move, plate: plateOf, count };
}

/** 3MF. Unpainted pieces: one plain model file, one object per part. Painted pieces (solids carry `slots`): laid out the way
 *  Bambu Studio writes a project: an assembly per part pointing at 3D/Objects/object_N.model, per-triangle `paint_color`
 *  filament codes, `Metadata/model_settings.config` and `Metadata/project_settings.config` with the filament colours, so the
 *  colours arrive as AMS filaments in Bambu Studio and Orca. Core `basematerials` colours are also written for other viewers. */
export async function threeMF(solids: Solid[], title: string, colours?: ModelColours): Promise<Uint8Array> {
  const painted = !!colours && solids.some((s) => s.slots?.some((v) => v > 1));
  const z = new JSZip();
  const types = (extra = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>${extra}</Types>`;
  const welded = solids.map((s) => weld(s.soup, s.slots));
  if (!painted) {
    const out: string[] = [`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}">\n <metadata name="Title">${esc(title)}</metadata>\n <metadata name="Application">Modeller</metadata>\n <resources>\n`];
    solids.forEach((s, i) => out.push(`  <object id="${i + 1}" name="${esc(s.name)}" type="model">\n${meshXml(welded[i], false)}\n  </object>\n`));
    out.push(' </resources>\n <build>\n'); const lay0 = layoutPlates(solids); solids.forEach((_, i) => out.push(`  <item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${num(lay0.move[i][0])} ${num(lay0.move[i][1])} 0"/>\n`)); out.push(' </build>\n</model>\n');
    z.file('[Content_Types].xml', types());
    z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL_TYPE}"/></Relationships>`);
    z.file('3D/3dmodel.model', out.join(''));
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
  // painted: Bambu project layout
  const pal = colours!.palette.map(hex6), used = Math.max(1, ...welded.map((w) => w.slots?.reduce((m, v) => Math.max(m, v), 1) ?? 1)), nF = Math.min(pal.length, Math.max(used, 1));
  // every piece on a 256 × 256 mm plate (the common Bambu bed), extra plates beside the first; Arrange in the slicer moves it anywhere else
  const lay = layoutPlates(solids), I = '1 0 0 0 1 0 0 0 1';
  const head = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="${PROD}" requiredextensions="p">\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <metadata name="Application">BambuStudio-${BAMBU_VERSION}</metadata>\n <metadata name="Title">${esc(title)}</metadata>\n <metadata name="Designer">Modeller</metadata>\n`;
  const bases = pal.slice(0, nF).map((c, i) => `<base name="Colour ${i + 1}" displaycolor="${c}FF"/>`).join('');
  const root: string[] = [head, ' <resources>\n'], rels: string[] = [], cfg: string[] = [];
  solids.forEach((s, i) => {
    const id = i + 1, file = `3D/Objects/object_${id}.model`;
    z.file(file, `${head} <resources>\n  <basematerials id="1">${bases}</basematerials>\n  <object id="1" name="${esc(s.name)}" type="model" pid="1" pindex="0">\n${meshXml(welded[i], true)}\n  </object>\n </resources>\n <build/>\n</model>\n`);
    rels.push(`<Relationship Target="/${file}" Id="rel-${id}" Type="${MODEL_TYPE}"/>`);
    root.push(`  <object id="${id}" name="${esc(s.name)}" type="model"><components><component p:path="/${file}" objectid="1" transform="${I} 0 0 0"/></components></object>\n`);
    cfg.push(` <object id="${id}">\n  <metadata key="name" value="${esc(s.name)}"/>\n  <metadata key="extruder" value="1"/>\n  <part id="1" subtype="normal_part">\n   <metadata key="name" value="${esc(s.part ?? s.name)}"/>\n   <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n   <metadata key="extruder" value="1"/>\n  </part>\n </object>\n`);
  });
  root.push(' </resources>\n <build>\n'); solids.forEach((_, i) => root.push(`  <item objectid="${i + 1}" transform="${I} ${num(lay.move[i][0])} ${num(lay.move[i][1])} 0" printable="1"/>\n`)); root.push(' </build>\n</model>\n');
  const plate = Array.from({ length: lay.count }, (_, p) => ` <plate>\n  <metadata key="plater_id" value="${p + 1}"/>\n  <metadata key="plater_name" value=""/>\n  <metadata key="locked" value="false"/>\n${solids.map((_, i) => (lay.plate[i] !== p ? '' : `  <model_instance>\n   <metadata key="object_id" value="${i + 1}"/>\n   <metadata key="instance_id" value="0"/>\n  </model_instance>\n`)).join('')} </plate>\n`).join('');
  z.file('[Content_Types].xml', types('<Default Extension="config" ContentType="text/xml"/>'));
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-0" Type="${MODEL_TYPE}"/></Relationships>`);
  z.file('3D/_rels/3dmodel.model.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  z.file('3D/3dmodel.model', root.join(''));
  z.file('Metadata/model_settings.config', `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${cfg.join('')}${plate}</config>\n`);
  z.file('Metadata/project_settings.config', JSON.stringify({
    version: BAMBU_VERSION, from: 'project', name: 'project_settings',
    printable_area: ['0x0', '256x0', '256x256', '0x256'], printable_height: '250',   // without a bed the slicer falls back to a 200 mm one
    filament_colour: pal.slice(0, nF), filament_type: pal.slice(0, nF).map(() => 'PLA'), filament_settings_id: pal.slice(0, nF).map(() => 'Generic PLA'),
  }, null, 2));
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}


/** glTF binary (GLB): metres, Y up (the importers convert back), one material per paint colour, no normals (viewers shade flat, which at this
 *  tessellation is smooth to the eye and keeps the file small). Written by hand: the format is a JSON header plus one binary buffer. */
export function glb(solids: Solid[], title: string, colours?: ModelColours): Uint8Array {
  const painted = isPainted(solids, colours);
  const chunks: Uint8Array[] = [], views: object[] = [], accessors: object[] = [], meshes: object[] = [], nodes: object[] = [], materials: object[] = [], matOf = new Map<number, number>();
  let off = 0;
  const add = (data: Uint8Array, target: number) => { views.push({ buffer: 0, byteOffset: off, byteLength: data.length, target }); chunks.push(data); off += data.length; return views.length - 1; };
  const material = (slot: number) => {
    let m = matOf.get(slot);
    if (m === undefined) { const [r, g, b] = slotColour(colours, slot); m = materials.length; matOf.set(slot, m); materials.push({ name: painted ? `Colour ${slot}` : 'Body', pbrMetallicRoughness: { baseColorFactor: [r / 255, g / 255, b / 255, 1], metallicFactor: 0, roughnessFactor: 0.55 } }); }
    return m;
  };
  solids.forEach((s) => {
    const w = weld(s.soup, painted ? s.slots : undefined), nv = w.verts.length / 3, pos = new Float32Array(nv * 3), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) {
      const x = w.verts[i * 3] / 1000, y = w.verts[i * 3 + 2] / 1000, z = -w.verts[i * 3 + 1] / 1000;   // mm, z up  →  m, y up (a rotation: winding is kept)
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
      lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z); hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
    }
    const pv = add(new Uint8Array(pos.buffer), 34962); accessors.push({ bufferView: pv, componentType: 5126, count: nv, type: 'VEC3', min: lo, max: hi });
    const posAcc = accessors.length - 1, prims: object[] = [];
    for (const [slot, list] of bySlot(w)) {
      const idx = new Uint32Array(list.length * 3); list.forEach((t, k) => { idx[k * 3] = w.tris[t]; idx[k * 3 + 1] = w.tris[t + 1]; idx[k * 3 + 2] = w.tris[t + 2]; });
      accessors.push({ bufferView: add(new Uint8Array(idx.buffer), 34963), componentType: 5125, count: idx.length, type: 'SCALAR' });
      prims.push({ attributes: { POSITION: posAcc }, indices: accessors.length - 1, material: material(slot), mode: 4 });
    }
    meshes.push({ name: s.name, primitives: prims }); nodes.push({ name: s.name, mesh: meshes.length - 1 });
  });
  const json = enc.encode(JSON.stringify({ asset: { version: '2.0', generator: 'Modeller', extras: { title, units: 'metres (the design is in millimetres)' } }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: off }] }));
  const jl = Math.ceil(json.length / 4) * 4, total = 12 + 8 + jl + 8 + off, out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true); out.fill(0x20, 20, 20 + jl); out.set(json, 20);
  dv.setUint32(20 + jl, off, true); dv.setUint32(24 + jl, 0x004e4942, true);
  let o = 28 + jl; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** COLLADA (.dae): millimetre units declared, Z up, a material per paint colour. SketchUp, Blender and Fusion read it. */
export function dae(solids: Solid[], title: string, colours?: ModelColours): Uint8Array {
  const painted = isPainted(solids, colours), used = new Set<number>(), out: string[] = [];
  const welded = solids.map((s) => weld(s.soup, painted ? s.slots : undefined));
  for (const w of welded) for (const k of bySlot(w).keys()) used.add(k);
  out.push(`<?xml version="1.0" encoding="UTF-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">\n <asset><contributor><authoring_tool>Modeller</authoring_tool></contributor><unit name="millimeter" meter="0.001"/><up_axis>Z_UP</up_axis><title>${esc(title)}</title></asset>\n <library_effects>\n`);
  for (const k of used) { const [r, g, b] = slotColour(colours, k).map((v) => num(v / 255)); out.push(`  <effect id="fx${k}"><profile_COMMON><technique sid="common"><lambert><diffuse><color>${r} ${g} ${b} 1</color></diffuse></lambert></technique></profile_COMMON></effect>\n`); }
  out.push(' </library_effects>\n <library_materials>\n'); for (const k of used) out.push(`  <material id="mat${k}" name="${painted ? `Colour ${k}` : 'Body'}"><instance_effect url="#fx${k}"/></material>\n`);
  out.push(' </library_materials>\n <library_geometries>\n');
  welded.forEach((w, i) => {
    const nv = w.verts.length / 3, name = esc(solids[i].name);
    out.push(`  <geometry id="g${i}" name="${name}"><mesh>\n   <source id="g${i}-p"><float_array id="g${i}-pa" count="${nv * 3}">${Array.from(w.verts, num).join(' ')}</float_array><technique_common><accessor source="#g${i}-pa" count="${nv}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>\n   <vertices id="g${i}-v"><input semantic="POSITION" source="#g${i}-p"/></vertices>\n`);
    for (const [slot, list] of bySlot(w)) out.push(`   <triangles material="m${slot}" count="${list.length}"><input semantic="VERTEX" source="#g${i}-v" offset="0"/><p>${list.map((t) => `${w.tris[t]} ${w.tris[t + 1]} ${w.tris[t + 2]}`).join(' ')}</p></triangles>\n`);
    out.push('  </mesh></geometry>\n');
  });
  out.push(' </library_geometries>\n <library_visual_scenes><visual_scene id="scene" name="scene">\n');
  welded.forEach((w, i) => out.push(`  <node id="n${i}" name="${esc(solids[i].name)}"><instance_geometry url="#g${i}"><bind_material><technique_common>${[...bySlot(w).keys()].map((k) => `<instance_material symbol="m${k}" target="#mat${k}"/>`).join('')}</technique_common></bind_material></instance_geometry></node>\n`));
  out.push(' </visual_scene></library_visual_scenes>\n <scene><instance_visual_scene url="#scene"/></scene>\n</COLLADA>\n');
  return enc.encode(out.join(''));
}

/** Binary FBX 7.4 (the version every importer reads): one mesh per solid, one material per paint colour, millimetres (FBX counts in cm), Z up.
 *  Arrays are zlib-compressed when the platform can (every browser and worker that runs the Modeller can). */
export async function fbx(solids: Solid[], title: string, colours?: ModelColours): Promise<Uint8Array> {
  const painted = isPainted(solids, colours);
  type P = { t: string; v: unknown };
  interface N { name: string; props: P[]; kids: N[] }
  const S = (v: string): P => ({ t: 'S', v }), I = (v: number): P => ({ t: 'I', v }), L = (v: number): P => ({ t: 'L', v }), D = (v: number): P => ({ t: 'D', v }), Dv = (v: Float64Array): P => ({ t: 'd', v }), Iv = (v: Int32Array): P => ({ t: 'i', v });
  const n = (name: string, props: P[] = [], kids: N[] = []): N => ({ name, props, kids });
  const p70 = (...rows: P[][]) => n('Properties70', [], rows.map((r) => n('P', r)));
  const zip = async (b: Uint8Array): Promise<Uint8Array | null> => { if (typeof CompressionStream === 'undefined') return null; try { return new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); } catch { return null; } };
  const arr = async (p: P): Promise<{ type: string; head: Uint8Array; body: Uint8Array }> => {
    const raw = new Uint8Array((p.v as ArrayBufferView).buffer, (p.v as ArrayBufferView).byteOffset, (p.v as ArrayBufferView).byteLength), len = (p.v as Float64Array | Int32Array).length, z = raw.length > 128 ? await zip(raw) : null, body = z && z.length < raw.length ? z : raw;
    const head = new Uint8Array(12), dv = new DataView(head.buffer); dv.setUint32(0, len, true); dv.setUint32(4, body === raw ? 0 : 1, true); dv.setUint32(8, body.length, true);
    return { type: p.t, head, body };
  };
  const enc2 = new TextEncoder();
  const chunks: Uint8Array[] = []; let off = 0;
  const push = (b: Uint8Array) => { chunks.push(b); off += b.length; };
  const u32 = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
  // a node is written once its properties are encoded; its end offset is then known (children are written after, so they are encoded first)
  const encode = async (node: N, base: number): Promise<Uint8Array> => {
    const props: Uint8Array[] = [];
    for (const p of node.props) {
      if (p.t === 'S') { const b = enc2.encode(p.v as string); props.push(Uint8Array.of(83), u32(b.length), b); }
      else if (p.t === 'R') { const b = p.v as Uint8Array; props.push(Uint8Array.of(82), u32(b.length), b); }
      else if (p.t === 'I') { const b = new Uint8Array(5); b[0] = 73; new DataView(b.buffer).setInt32(1, p.v as number, true); props.push(b); }
      else if (p.t === 'L') { const b = new Uint8Array(9); b[0] = 76; new DataView(b.buffer).setBigInt64(1, BigInt(p.v as number), true); props.push(b); }
      else if (p.t === 'C') props.push(Uint8Array.of(67, p.v as number));
      else if (p.t === 'D') { const b = new Uint8Array(9); b[0] = 68; new DataView(b.buffer).setFloat64(1, p.v as number, true); props.push(b); }
      else { const a = await arr(p); props.push(Uint8Array.of(a.type.charCodeAt(0)), a.head, a.body); }
    }
    const name = enc2.encode(node.name), plen = props.reduce((a, b) => a + b.length, 0), headLen = 13 + name.length + plen;
    const kidBytes: Uint8Array[] = []; let kp = base + headLen;
    for (const k of node.kids) { const kb = await encode(k, kp); kidBytes.push(kb); kp += kb.length; }
    if (node.kids.length) { kidBytes.push(new Uint8Array(13)); kp += 13; }
    const out = new Uint8Array(kp - base), dv = new DataView(out.buffer);
    dv.setUint32(0, kp, true); dv.setUint32(4, node.props.length, true); dv.setUint32(8, plen, true); out[12] = name.length; out.set(name, 13);
    let o = 13 + name.length; for (const b of props) { out.set(b, o); o += b.length; } for (const b of kidBytes) { out.set(b, o); o += b.length; }
    return out;
  };

  const used = new Set<number>(); const welded = solids.map((s) => weld(s.soup, painted ? s.slots : undefined));
  for (const w of welded) for (const k of bySlot(w).keys()) used.add(k);
  const slotList = [...used].sort((a, b) => a - b), matIndex = new Map(slotList.map((k, i) => [k, i]));
  let id = 1000; const next = () => ++id;
  const objects: N[] = [], conns: N[] = [], matId = new Map<number, number>();
  for (const k of slotList) {
    const mid = next(), [r, g, b] = slotColour(colours, k).map((v) => v / 255); matId.set(k, mid);
    objects.push(n('Material', [L(mid), S(`${painted ? `Colour ${k}` : 'Body'}\x00\x01Material`), S('')], [n('Version', [I(102)]), n('ShadingModel', [S('phong')]), n('MultiLayer', [I(0)]), p70([S('DiffuseColor'), S('Color'), S(''), S('A'), D(r), D(g), D(b)], [S('Diffuse'), S('Vector3D'), S('Vector'), S(''), D(r), D(g), D(b)], [S('SpecularFactor'), S('Number'), S(''), S('A'), D(0.1)], [S('Shininess'), S('Number'), S(''), S('A'), D(20)])]));
  }
  welded.forEach((w, i) => {
    const gid = next(), mid = next(), nm = solids[i].name.replace(/[^\x20-\x7e]/g, '_'), nv = w.verts.length / 3, verts = new Float64Array(nv * 3); for (let k = 0; k < verts.length; k++) verts[k] = w.verts[k];
    const idx = new Int32Array(w.tris.length), mats = new Int32Array(w.tris.length / 3);
    for (let t = 0; t < w.tris.length; t += 3) { idx[t] = w.tris[t]; idx[t + 1] = w.tris[t + 1]; idx[t + 2] = -w.tris[t + 2] - 1; mats[t / 3] = matIndex.get(w.slots?.[t / 3] ?? 1) ?? 0; }
    objects.push(n('Geometry', [L(gid), S(`${nm}\x00\x01Geometry`), S('Mesh')], [n('Properties70'), n('GeometryVersion', [I(124)]), n('Vertices', [Dv(verts)]), n('PolygonVertexIndex', [Iv(idx)]),
      n('LayerElementMaterial', [I(0)], [n('Version', [I(101)]), n('Name', [S('')]), n('MappingInformationType', [S('ByPolygon')]), n('ReferenceInformationType', [S('IndexToDirect')]), n('Materials', [Iv(mats)])]),
      n('Layer', [I(0)], [n('Version', [I(100)]), n('LayerElement', [], [n('Type', [S('LayerElementMaterial')]), n('TypedIndex', [I(0)])])])]));
    objects.push(n('Model', [L(mid), S(`${nm}\x00\x01Model`), S('Mesh')], [n('Version', [I(232)]), p70([S('InheritType'), S('enum'), S(''), S(''), I(1)], [S('DefaultAttributeIndex'), S('int'), S('Integer'), S(''), I(0)]), n('Shading', [{ t: 'C', v: 1 } as P]), n('Culling', [S('CullingOff')])]));
    conns.push(n('C', [S('OO'), L(mid), L(0)]), n('C', [S('OO'), L(gid), L(mid)]));
    for (const k of slotList) conns.push(n('C', [S('OO'), L(matId.get(k)!), L(mid)]));   // every model lists every material, so the per-polygon index means the same everywhere
  });
  const props7 = (...r: P[][]) => p70(...r);
  const top: N[] = [
    n('FBXHeaderExtension', [], [n('FBXHeaderVersion', [I(1003)]), n('FBXVersion', [I(7400)]), n('Creator', [S(`Modeller: ${title}`)])]),
    n('FileId', [{ t: 'R', v: Uint8Array.from([0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1]) }]),
    n('CreationTime', [S('1970-01-01 10:00:00:000')]), n('Creator', [S('Modeller')]),
    n('GlobalSettings', [], [n('Version', [I(1000)]), props7([S('UpAxis'), S('int'), S('Integer'), S(''), I(2)], [S('UpAxisSign'), S('int'), S('Integer'), S(''), I(1)], [S('FrontAxis'), S('int'), S('Integer'), S(''), I(1)], [S('FrontAxisSign'), S('int'), S('Integer'), S(''), I(-1)], [S('CoordAxis'), S('int'), S('Integer'), S(''), I(0)], [S('CoordAxisSign'), S('int'), S('Integer'), S(''), I(1)], [S('UnitScaleFactor'), S('double'), S('Number'), S(''), D(0.1)], [S('OriginalUnitScaleFactor'), S('double'), S('Number'), S(''), D(0.1)])]),
    n('Documents', [], [n('Count', [I(1)]), n('Document', [L(next()), S('Scene'), S('Scene')], [props7([S('SourceObject'), S('object'), S(''), S('')], [S('ActiveAnimStackName'), S('KString'), S(''), S(''), S('')]), n('RootNode', [L(0)])])]),
    n('References'),
    n('Definitions', [], [n('Version', [I(100)]), n('Count', [I(1 + objects.length)]), n('ObjectType', [S('GlobalSettings')], [n('Count', [I(1)])]), n('ObjectType', [S('Model')], [n('Count', [I(solids.length)])]), n('ObjectType', [S('Geometry')], [n('Count', [I(solids.length)])]), n('ObjectType', [S('Material')], [n('Count', [I(slotList.length)])])]),
    n('Objects', [], objects), n('Connections', [], conns), n('Takes', [], [n('Current', [S('')])]),
  ];
  push(enc2.encode('Kaydara FBX Binary  \x00')); push(Uint8Array.of(0x1a, 0x00)); push(u32(7400));
  for (const t of top) push(await encode(t, off));
  push(new Uint8Array(13));
  push(Uint8Array.from([0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e])); push(new Uint8Array(4));
  let pad = ((off + 15) & -16) - off; if (pad === 0) pad = 16; push(new Uint8Array(pad)); push(u32(7400)); push(new Uint8Array(120));
  push(Uint8Array.from([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]));
  const out = new Uint8Array(off); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export interface ExportFile { name: string; data: Uint8Array; mime: string }
const MIME: Record<MeshFormat, string> = { fbx: 'application/octet-stream', glb: 'model/gltf-binary', dae: 'model/vnd.collada+xml', stl: 'model/stl', 'stl-ascii': 'model/stl', '3mf': 'model/3mf', obj: 'text/plain', ply: 'application/octet-stream', amf: 'application/xml' };
/** Write the solids in a format. `base` is the file name without extension. */
export async function writeModel(solids: Solid[], fmt: MeshFormat, base: string, colours?: ModelColours): Promise<ExportFile> {
  const ext = FORMATS.find((f) => f.id === fmt)!.ext;
  if (fmt === 'obj' && isPainted(solids, colours)) {   // an OBJ keeps colours in a second file, so a painted one travels as a zip of both
    const z = new JSZip(); z.file(`${base}.obj`, obj(solids, base, colours)); z.file(`${base}.mtl`, mtl(solids, colours!));
    return { name: `${base}-obj.zip`, data: await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }), mime: 'application/zip' };
  }
  const data = fmt === 'stl' ? stlBinary(merged(solids)) : fmt === 'stl-ascii' ? stlAscii(solids) : fmt === '3mf' ? await threeMF(solids, base, colours) : fmt === 'obj' ? obj(solids, base) : fmt === 'ply' ? ply(solids, colours) : fmt === 'glb' ? glb(solids, base, colours) : fmt === 'fbx' ? await fbx(solids, base, colours) : fmt === 'dae' ? dae(solids, base, colours) : await zipAmf(amf(solids, base), base);
  return { name: `${base}.${ext}`, data, mime: MIME[fmt] };
}

/** Look at a finished file before it is handed over: a reason when it would not open (empty, no triangles, truncated, or far too big for a slicer), else null. */
export function checkExportFile(fmt: ModelFormat, f: { data: Uint8Array }): string | null {
  const b = f.data, mb = b.length / 1048576;
  if (b.length < 200) return 'The file came out empty: nothing was exported. Try again, and tell us if it happens twice.';
  if (mb > 600) return `The file would be ${Math.round(mb)} MB, far more than a slicer can open. Lower the relief count or depth, or pick a plainer relief, and export again.`;
  if (fmt === 'stl') {
    const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(80, true);
    if (n === 0) return 'The STL has no triangles: the model came out empty.';
    if (84 + n * 50 !== b.length) return 'The STL is incomplete (its size does not match its triangle count).';
  } else if (fmt === '3mf') {
    if (b[0] !== 0x50 || b[1] !== 0x4b) return 'The 3MF is not a valid archive.';
  } else if (fmt === 'step' || fmt === 'stpz') {
    const tail = new TextDecoder().decode(b.subarray(Math.max(0, b.length - 80)));
    if (!tail.includes('END-ISO-10303-21')) return 'The STEP file is incomplete (it ends early).';
  }
  return null;
}

/** STEP as .stpZ (gzip, the way ISO 10303-21 compresses it). */
export async function gzipStep(f: ExportFile): Promise<ExportFile> {
  const gz = new Uint8Array(await new Response(new Blob([f.data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  return { name: f.name.replace(/\.step$/i, '.stpZ'), data: gz, mime: 'application/gzip' };
}
