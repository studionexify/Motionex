// Model writers for the Modeller: STL (binary / ASCII), 3MF, OBJ, PLY and AMF from named triangle soups
// (9 floats per triangle, mm, z up). Indexed formats weld vertices first, so shared corners are one vertex.
import JSZip from 'jszip';

export interface Solid { name: string; soup: Float32Array }
export type ModelFormat = 'stl' | 'stl-ascii' | '3mf' | 'obj' | 'ply' | 'amf';
export const FORMATS: { id: ModelFormat; label: string; ext: string; hint: string }[] = [
  { id: 'stl', label: 'STL (binary)', ext: 'stl', hint: 'Works everywhere. One mesh, no units or names.' },
  { id: '3mf', label: '3MF', ext: '3mf', hint: 'Modern slicer format: millimetre units, each part of a set is its own object.' },
  { id: 'obj', label: 'OBJ', ext: 'obj', hint: 'Plain text mesh, one named group per part. Opens in any 3D or CAD tool.' },
  { id: 'ply', label: 'PLY', ext: 'ply', hint: 'Binary mesh for scanning and mesh tools.' },
  { id: 'amf', label: 'AMF', ext: 'amf', hint: 'Additive Manufacturing File: millimetre units, one object per part.' },
  { id: 'stl-ascii', label: 'STL (text)', ext: 'stl', hint: 'Human-readable STL. Large files.' },
];
export interface Welded { verts: Float32Array; tris: Uint32Array }

/** Merge corners that sit at the same point (within 0.1 µm) and drop zero-area triangles. */
export function weld(soup: Float32Array): Welded {
  const n = soup.length / 3, map = new Map<string, number>(), ids = new Uint32Array(n), out: number[] = [];
  const Q = 1e4;
  for (let k = 0; k < n; k++) {
    const x = soup[k * 3], y = soup[k * 3 + 1], z = soup[k * 3 + 2];
    const key = `${Math.round(x * Q)},${Math.round(y * Q)},${Math.round(z * Q)}`;
    let id = map.get(key);
    if (id === undefined) { id = out.length / 3; map.set(key, id); out.push(x, y, z); }
    ids[k] = id;
  }
  const tris: number[] = [];
  for (let t = 0; t < n; t += 3) { const a = ids[t], b = ids[t + 1], c = ids[t + 2]; if (a !== b && b !== c && a !== c) tris.push(a, b, c); }
  return { verts: Float32Array.from(out), tris: Uint32Array.from(tris) };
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
  enc.encodeInto('Motionex Modeller', new Uint8Array(buf, 0, 80));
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
  const out: string[] = [`# ${title}\n# Motionex Modeller · units: millimetres · z up\n`];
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
  const head = enc.encode(`ply\nformat binary_little_endian 1.0\ncomment Motionex Modeller, millimetres, z up\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nelement face ${nt}\nproperty list uchar uint vertex_indices\nend_header\n`);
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

export async function threeMF(solids: Solid[], title: string): Promise<Uint8Array> {
  const out: string[] = [`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <metadata name="Title">${esc(title)}</metadata>\n <metadata name="Application">Motionex Modeller</metadata>\n <resources>\n`];
  solids.forEach((s, i) => {
    const w = weld(s.soup);
    out.push(`  <object id="${i + 1}" name="${esc(s.name)}" type="model">\n   <mesh>\n    <vertices>\n`);
    for (let k = 0; k < w.verts.length; k += 3) out.push(`     <vertex x="${num(w.verts[k])}" y="${num(w.verts[k + 1])}" z="${num(w.verts[k + 2])}"/>\n`);
    out.push('    </vertices>\n    <triangles>\n');
    for (let t = 0; t < w.tris.length; t += 3) out.push(`     <triangle v1="${w.tris[t]}" v2="${w.tris[t + 1]}" v3="${w.tris[t + 2]}"/>\n`);
    out.push('    </triangles>\n   </mesh>\n  </object>\n');
  });
  out.push(' </resources>\n <build>\n');
  solids.forEach((_, i) => out.push(`  <item objectid="${i + 1}"/>\n`));
  out.push(' </build>\n</model>\n');
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
  z.file('3D/3dmodel.model', out.join(''));
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export interface ExportFile { name: string; data: Uint8Array; mime: string }
const MIME: Record<ModelFormat, string> = { stl: 'model/stl', 'stl-ascii': 'model/stl', '3mf': 'model/3mf', obj: 'text/plain', ply: 'application/octet-stream', amf: 'application/xml' };
/** Write the solids in a format. `base` is the file name without extension. */
export async function writeModel(solids: Solid[], fmt: ModelFormat, base: string): Promise<ExportFile> {
  const ext = FORMATS.find((f) => f.id === fmt)!.ext;
  const data = fmt === 'stl' ? stlBinary(merged(solids)) : fmt === 'stl-ascii' ? stlAscii(solids) : fmt === '3mf' ? await threeMF(solids, base) : fmt === 'obj' ? obj(solids, base) : fmt === 'ply' ? ply(solids) : amf(solids, base);
  return { name: `${base}.${ext}`, data, mime: MIME[fmt] };
}
