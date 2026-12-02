// Exports must open in a slicer: dense reliefs are meshed within a triangle budget, and every file is checked before it is handed over.
import { describe, expect, it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign } from '../../src/workbench/design';
import { cadRevolvedExportSolids } from '../../src/cad/builtCad';
import { EXPORT_TRIANGLES } from '../../src/cad/coasterMesh';
import { checkExportFile, stlBinary, writeModel } from '../../src/io/modelexport';

describe('file check', () => {
  it('passes a good STL and 3MF, refuses empty, truncated, oversized files', async () => {
    const soup = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 1]);
    const stl = stlBinary(soup);
    expect(checkExportFile('stl', { data: stl })).toBeNull();
    expect(checkExportFile('stl', { data: stl.subarray(0, stl.length - 50) })).toMatch(/incomplete/);
    expect(checkExportFile('stl', { data: new Uint8Array(0) })).toMatch(/empty/);
    const zeroTri = stlBinary(new Float32Array(0)); const padded = new Uint8Array(400); padded.set(zeroTri);
    expect(checkExportFile('stl', { data: padded })).toMatch(/no triangles|incomplete/);
    const m = await writeModel([{ name: 'a', soup }], '3mf', 'a');
    expect(checkExportFile('3mf', m)).toBeNull();
    expect(checkExportFile('3mf', { data: new Uint8Array(500).fill(7) })).toMatch(/not a valid/);
    expect(checkExportFile('step', { data: new TextEncoder().encode('ISO-10303-21;' + 'x'.repeat(400)) })).toMatch(/incomplete/);
  });
});

describe('triangle budget', () => {
  it('a densely ribbed vase stays within the budget (it was 2.5 million triangles, 120 MB)', async () => {
    const K = await kernel(), d = defaultDesign('vase');
    d.relief = { ...d.relief, kind: 'ribbed', count: 60, depth: 1.2 };
    const t0 = Date.now(), solids = await cadRevolvedExportSolids(K, d);
    const tris = solids.reduce((a, s) => a + s.soup.length / 9, 0);
    console.log('BUDGET ribbed 60:', tris, 'triangles,', Math.round((Date.now() - t0) / 1000), 's');
    expect(tris).toBeGreaterThan(50_000);
    expect(tris).toBeLessThanOrEqual(EXPORT_TRIANGLES * 1.1);
    const stl = await writeModel(solids, 'stl', 'v'); expect(checkExportFile('stl', stl)).toBeNull();
    expect(stl.data.length / 1048576).toBeLessThan(50);
  }, 900_000);
  it('a plain vase keeps the finest mesh', async () => {
    const K = await kernel(), d = defaultDesign('vase');
    const solids = await cadRevolvedExportSolids(K, d), tris = solids.reduce((a, s) => a + s.soup.length / 9, 0);
    expect(tris).toBeGreaterThan(150_000);
  }, 300_000);
});
