// CAD face painting: a region holds ids of whole B-rep faces, and the view mesh and the export mesh (different tessellations) paint the same faces.
import { describe, expect, it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign } from '../../src/workbench/design';
import { cadBuiltMesh, cadExportSolids, cadRevolvedExportSolids, cadRevolvedMesh } from '../../src/cad/builtCad';
import { meshSlots } from '../../src/workbench/meshbuild';
import { defaultPaint, newRegion } from '../../src/workbench/paint';

const bbox = (soup: ArrayLike<number>, slots: Uint8Array, want: number) => {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; let n = 0;
  for (let t = 0; t < slots.length; t++) if (slots[t] === want) { n++; for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) { const x = soup[t * 9 + v * 3 + a]; lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); } }
  return { n, lo, hi };
};

describe('CAD face paint', () => {
  it('the view and the export paint the same B-rep faces', async () => {
    const K = await kernel(), d = defaultDesign('vase');
    const m = await cadRevolvedMesh(K, d, 'view'), ids = m.faceIds!;
    expect(ids.length).toBe(m.triangles);
    const count = new Map<number, number>(); for (const id of ids) count.set(id, (count.get(id) ?? 0) + 1);
    expect(count.size).toBeGreaterThan(3);   // outer wall patches, inner wall patches, rim, base, floor
    const big = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];   // the face with the most triangles
    const r = newRegion('cadface', d, 2); r.faces = [big]; d.paint = { ...defaultPaint(), regions: [r] };
    const view = bbox(m.position, meshSlots(d, m)!, 2);
    const sol = await cadRevolvedExportSolids(K, d), ex = sol.map((s) => bbox(s.soup, s.slots!, 2)).filter((b) => b.n > 0);
    expect(view.n).toBeGreaterThan(0); expect(ex.length).toBe(1); expect(ex[0].n).toBeGreaterThan(view.n);   // the export mesh is finer: more triangles on the same face
    for (let a = 0; a < 3; a++) { expect(Math.abs(ex[0].lo[a] - view.lo[a])).toBeLessThan(0.6); expect(Math.abs(ex[0].hi[a] - view.hi[a])).toBeLessThan(0.6); }
    expect(view.n).toBeLessThan(m.triangles);   // only that face, not the piece
  }, 180_000);
  it('coasters: a plate face clicked in the view is the same face in the export', async () => {
    const K = await kernel(), d = defaultDesign('coaster'); d.coaster!.count = 1;
    const m = cadBuiltMesh(K, d, 'view'), ids = m.faceIds!;
    expect(ids.length).toBe(m.triangles);
    const plate = m.ranges!.find((r) => r.part === 'plate-1')!, count = new Map<number, number>();
    for (let t = plate.from; t < plate.to; t++) count.set(ids[t], (count.get(ids[t]) ?? 0) + 1);
    const big = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    expect(big).toBeGreaterThanOrEqual(1_000_000);   // a plate face, not a case face
    const r = newRegion('cadface', d, 2); r.faces = [big]; d.paint = { ...defaultPaint(), regions: [r] };
    const view = bbox(m.position, meshSlots(d, m)!, 2);
    const ex = cadExportSolids(K, d, 'all').map((s) => ({ name: s.name, ...bbox(s.soup, s.slots!, 2) })).filter((b) => b.n > 0);
    expect(view.n).toBeGreaterThan(0); expect(ex.map((e) => e.name)).toEqual(['plate-1']);
    for (let a = 0; a < 3; a++) { expect(Math.abs(ex[0].lo[a] - view.lo[a])).toBeLessThan(0.6); expect(Math.abs(ex[0].hi[a] - view.hi[a])).toBeLessThan(0.6); }
  }, 180_000);
});
