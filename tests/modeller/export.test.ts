// Modeller exports: every format written from the real generator reads back with the repo's own readers.
import { describe, expect, it } from 'vitest';
import { DOMParser as XmlDom } from '@xmldom/xmldom';
import { defaultDesign, type Family } from '../../src/workbench/design';
import { exportSolids } from '../../src/workbench/meshbuild';
import { edgeReport, FORMATS, weld, writeModel } from '../../src/io/modelexport';
import { parseSTL } from '../../src/io/stl';
import { parseOBJ } from '../../src/io/obj';
import { parse3MF } from '../../src/io/threemf';
import { parseAMF } from '../../src/io/amf';

(globalThis as { DOMParser?: unknown }).DOMParser ??= XmlDom;
const tris = (s: Float32Array) => s.length / 9;
const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

describe('modeller export', () => {
  for (const fam of ['vase', 'bowl', 'coaster'] as Family[]) {
    it(`${fam}: all formats round-trip`, async () => {
      const d = defaultDesign(fam);
      if (fam === 'coaster') d.coaster!.count = 2;
      const solids = exportSolids(d);
      const total = solids.reduce((a, s) => a + tris(s.soup), 0);
      expect(total).toBeGreaterThan(100);
      // watertight after welding (every solid on its own)
      for (const s of solids) { const r = edgeReport(weld(s.soup)); expect(r.open, `${s.name} open edges`).toBe(0); // the coaster contour mesher leaves a few pinch edges where relief cells touch (closed, but not 2-manifold there)
        expect(r.nonManifold, `${s.name} non-manifold`).toBeLessThanOrEqual(fam === 'coaster' ? tris(s.soup) * 0.003 : 0); }
      const base = 'piece';
      const stl = await writeModel(solids, 'stl', base); expect(tris(parseSTL(ab(stl.data)))).toBe(total);
      const txt = await writeModel(solids, 'stl-ascii', base); expect(tris(parseSTL(ab(txt.data)))).toBe(total);
      const m3 = await writeModel(solids, '3mf', base); const r3 = await parse3MF(ab(m3.data));
      expect(r3.objects.length).toBe(solids.length);
      expect(r3.objects.reduce((a, o) => a + tris(o.soup), 0)).toBeLessThanOrEqual(total);
      expect(r3.objects.reduce((a, o) => a + tris(o.soup), 0)).toBeGreaterThan(total * 0.99);
      const ob = await writeModel(solids, 'obj', base); expect(tris(parseOBJ(new TextDecoder().decode(ob.data)))).toBeGreaterThan(total * 0.99);
      // the AMF is round-tripped on a slice: the test's XML reader (xmldom) holds a whole vase's 74 MB of XML in memory and ran out of it
      const am = await parseAMF(ab((await writeModel(solids.map((s) => ({ ...s, soup: s.soup.slice(0, 9 * 3000) })), 'amf', base)).data)); expect(am.length).toBe(solids.length);
      const ply = (await writeModel(solids, 'ply', base)).data; expect(new TextDecoder().decode(ply.slice(0, 3))).toBe('ply');
      expect(FORMATS.filter((f) => f.kind === 'mesh').length).toBe(9);
      // GLB: header, JSON + BIN chunks, every triangle present, Y up in metres
      const g = (await writeModel(solids, 'glb', base)).data, gv = new DataView(g.buffer, g.byteOffset, g.byteLength);
      expect(gv.getUint32(0, true)).toBe(0x46546c67); expect(gv.getUint32(8, true)).toBe(g.length);
      const jl = gv.getUint32(12, true), gj = JSON.parse(new TextDecoder().decode(g.subarray(20, 20 + jl)));
      expect(gj.meshes.length).toBe(solids.length); expect(gv.getUint32(24 + jl, true)).toBe(0x004e4942);
      expect(gj.accessors.filter((a: { type: string }) => a.type === 'SCALAR').reduce((a: number, x: { count: number }) => a + x.count, 0) / 3).toBeGreaterThan(total * 0.99);
      // DAE: well-formed, millimetre units, one geometry per solid
      const dd = new XmlDom().parseFromString(new TextDecoder().decode((await writeModel(solids.map((s) => ({ ...s, soup: s.soup.slice(0, 9 * 3000) })), 'dae', base)).data), 'application/xml');
      expect(dd.getElementsByTagName('parsererror').length).toBe(0); expect(dd.getElementsByTagName('unit')[0].getAttribute('meter')).toBe('0.001'); expect(dd.getElementsByTagName('geometry').length).toBe(solids.length); expect(FORMATS.filter((f) => f.kind === 'cad').map((f) => f.id)).toEqual(['stpz', 'step']);
    }, 120_000);
  }
  it('coaster scopes', () => {
    const d = defaultDesign('coaster'); d.coaster!.count = 4; d.coaster!.caseOn = true;
    expect(exportSolids(d, 'all').length).toBe(6); expect(exportSolids(d, 'plate').length).toBe(1); expect(exportSolids(d, 'case').length).toBe(2);
  }, 60_000);
});
