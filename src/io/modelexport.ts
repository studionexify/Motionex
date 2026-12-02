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
export type MeshFormat = 'stl' | 'stl-ascii' | '3mf' | 'obj' | 'ply' | 'amf';
/** CAD formats hold exact surfaces (B-rep), written from the CAD model, never from triangles. */
export type CadFormat = 'step';
export type ModelFormat = MeshFormat | CadFormat;
export const isCadFormat = (f: ModelFormat): f is CadFormat => f === 'step';
export const FORMATS: { id: ModelFormat; label: string; ext: string; hint: string; kind: 'cad' | 'mesh' }[] = [
  { id: 'step', label: 'STEP', ext: 'step', kind: 'cad', hint: 'CAD solid with exact surfaces and edges, in millimetres. Opens in Fusion, SolidWorks, FreeCAD, Onshape, Rhino. Walls are NURBS surfaces fitted to the design.' },
  { id: 'stl', label: 'STL', ext: 'stl', kind: 'mesh', hint: 'Works everywhere. One mesh, no units or names.' },
  { id: '3mf', label: '3MF', ext: '3mf', kind: 'mesh', hint: 'Modern slicer format: millimetre units, each part of a set is its own object.' },
  { id: 'obj', label: 'OBJ', ext: 'obj', kind: 'mesh', hint: 'Plain text mesh, one named group per part. Opens in any 3D or CAD tool.' },
  { id: 'ply', label: 'PLY', ext: 'ply', kind: 'mesh', hint: 'Binary mesh for scanning and mesh tools.' },
  { id: 'amf', label: 'AMF', ext: 'amf', kind: 'mesh', hint: 'Additive Manufacturing File: millimetre units, one object per part.' },
  { id: 'stl-ascii', label: 'STL (text)', ext: 'stl', kind: 'mesh', hint: 'Human-readable STL. Large files.' },
];
export interface Welded { verts: Float32Array; tris: Uint32Array; /** slot per kept triangle */ slots?: Uint8Array }

/** Merge corners that sit at the same point (within 0.1 µm) and drop zero-area triangles. */
export function weld(soup: Float32Array, slots?: Uint8Array): Welded {
  // Open-addressing hash on the quantised corner, typed arrays only: a string-keyed Map ran out of memory at a few million corners.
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
  const tris = new Uint32Array(n), keep = slots ? new Uint8Array(n / 3) : undefined;
  let nt = 0;
  for (let t = 0; t < n; t += 3) { const a = ids[t], b = ids[t + 1], c = ids[t + 2]; if (a !== b && b !== c && a !== c) { tris[nt * 3] = a; tris[nt * 3 + 1] = b; tris[nt * 3 + 2] = c; if (keep) keep[nt] = slots![t / 3]; nt++; } }
  return { verts: out.slice(0, nu * 3), tris: tris.slice(0, nt * 3), slots: keep?.slice(0, nt) };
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

export function obj(solids: Solid[], title: string): Uint8Array {
  const out: string[] = [`# ${title}\n# Modeller · units: millimetres · z up\n`];
  let base = 1;
  for (const s of solids) {
    const w = weld(s.soup);
    out.push(`o ${s.name.replace(/\s+/g, '_')}\n`);
    for (let i = 0; i < w.verts.length; i += 3) out.push(`v ${num(w.verts[i])} ${num(w.verts[i + 1])} ${num(w.verts[i + 2])}\n`);
    for (let t = 0; t < w.tris.length; t += 3) out.push(`f ${w.tris[t] + base} ${w.tris[t + 1] + base} ${w.tris[t + 2] + base}\n`);
    base += w.verts.length / 3;
  }
  return enc.encode(out.join(''));
}

export function ply(solids: Solid[]): Uint8Array {
  const w = weld(merged(solids)), nv = w.verts.length / 3, nt = w.tris.length / 3;
  const head = enc.encode(`ply\nformat binary_little_endian 1.0\ncomment Modeller, millimetres, z up\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nelement face ${nt}\nproperty list uchar uint vertex_indices\nend_header\n`);
  const buf = new ArrayBuffer(head.length + nv * 12 + nt * 13), v = new DataView(buf);
  new Uint8Array(buf).set(head);
  let o = head.length;
  for (let i = 0; i < w.verts.length; i++) { v.setFloat32(o, w.verts[i], true); o += 4; }
  for (let t = 0; t < w.tris.length; t += 3) { v.setUint8(o++, 3); for (let i = 0; i < 3; i++) { v.setUint32(o, w.tris[t + i], true); o += 4; } }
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
    out.push(' </resources>\n <build>\n'); solids.forEach((_, i) => out.push(`  <item objectid="${i + 1}"/>\n`)); out.push(' </build>\n</model>\n');
    z.file('[Content_Types].xml', types());
    z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL_TYPE}"/></Relationships>`);
    z.file('3D/3dmodel.model', out.join(''));
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
  // painted: Bambu project layout
  const pal = colours!.palette.map(hex6), used = Math.max(1, ...welded.map((w) => w.slots?.reduce((m, v) => Math.max(m, v), 1) ?? 1)), nF = Math.min(pal.length, Math.max(used, 1));
  // centre the set on a 256 × 256 mm plate (the common Bambu bed); Arrange in the slicer moves it anywhere else
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const s of solids) for (let k = 0; k < s.soup.length; k += 3) { x0 = Math.min(x0, s.soup[k]); x1 = Math.max(x1, s.soup[k]); y0 = Math.min(y0, s.soup[k + 1]); y1 = Math.max(y1, s.soup[k + 1]); }
  const tx = 128 - (x0 + x1) / 2, ty = 128 - (y0 + y1) / 2, I = '1 0 0 0 1 0 0 0 1';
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
  root.push(' </resources>\n <build>\n'); solids.forEach((_, i) => root.push(`  <item objectid="${i + 1}" transform="${I} ${num(tx)} ${num(ty)} 0" printable="1"/>\n`)); root.push(' </build>\n</model>\n');
  const plate = ` <plate>\n  <metadata key="plater_id" value="1"/>\n  <metadata key="plater_name" value=""/>\n  <metadata key="locked" value="false"/>\n${solids.map((_, i) => `  <model_instance>\n   <metadata key="object_id" value="${i + 1}"/>\n   <metadata key="instance_id" value="0"/>\n  </model_instance>\n`).join('')} </plate>\n`;
  z.file('[Content_Types].xml', types('<Default Extension="config" ContentType="text/xml"/>'));
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-0" Type="${MODEL_TYPE}"/></Relationships>`);
  z.file('3D/_rels/3dmodel.model.rels', `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  z.file('3D/3dmodel.model', root.join(''));
  z.file('Metadata/model_settings.config', `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${cfg.join('')}${plate}</config>\n`);
  z.file('Metadata/project_settings.config', JSON.stringify({
    version: BAMBU_VERSION, from: 'project', name: 'project_settings',
    filament_colour: pal.slice(0, nF), filament_type: pal.slice(0, nF).map(() => 'PLA'), filament_settings_id: pal.slice(0, nF).map(() => 'Generic PLA'),
  }, null, 2));
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export interface ExportFile { name: string; data: Uint8Array; mime: string }
const MIME: Record<MeshFormat, string> = { stl: 'model/stl', 'stl-ascii': 'model/stl', '3mf': 'model/3mf', obj: 'text/plain', ply: 'application/octet-stream', amf: 'application/xml' };
/** Write the solids in a format. `base` is the file name without extension. */
export async function writeModel(solids: Solid[], fmt: MeshFormat, base: string, colours?: ModelColours): Promise<ExportFile> {
  const ext = FORMATS.find((f) => f.id === fmt)!.ext;
  const data = fmt === 'stl' ? stlBinary(merged(solids)) : fmt === 'stl-ascii' ? stlAscii(solids) : fmt === '3mf' ? await threeMF(solids, base, colours) : fmt === 'obj' ? obj(solids, base) : fmt === 'ply' ? ply(solids) : await zipAmf(amf(solids, base), base);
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
  } else if (fmt === 'step') {
    const tail = new TextDecoder().decode(b.subarray(Math.max(0, b.length - 80)));
    if (!tail.includes('END-ISO-10303-21')) return 'The STEP file is incomplete (it ends early).';
  }
  return null;
}
