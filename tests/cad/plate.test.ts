import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildCase, buildPlate } from '../../src/cad/coasterCad';

const require = createRequire(import.meta.url);
async function readBack(bytes: Uint8Array) {
  const occt = await require('occt-import-js')();
  const r = occt.ReadStepFile(bytes, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.05 });
  let vol = 0, open = 0;
  for (const m of r.meshes) {
    const p = m.attributes.position.array as number[], ix = m.index.array as number[];
    const edge = new Map<string, number>(); const key = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
    // weld by coordinates
    const ids = new Map<string, number>(), id = (i: number) => { const k = `${p[i * 3].toFixed(4)},${p[i * 3 + 1].toFixed(4)},${p[i * 3 + 2].toFixed(4)}`; let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
    for (let t = 0; t < ix.length; t += 3) { const a = id(ix[t]), b = id(ix[t + 1]), c = id(ix[t + 2]); for (const [x, y] of [[a, b], [b, c], [c, a]]) { const k = key(x, y); edge.set(k, (edge.get(k) ?? 0) + 1); } }
    for (const n of edge.values()) if (n === 1) open++;
    for (let t = 0; t < ix.length; t += 3) { const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3; vol += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]); }
  }
  return { ok: r.success, bodies: r.meshes.length, vol: Math.abs(vol / 6), open };
}

describe('CAD coaster parts', () => {
  it('plate and case: exact solids, STEP reads back closed with matching volume', async () => {
    const K = await kernel(), d = defaultDesign('coaster');
    const plate = buildPlate(K, d), cs = buildCase(K, d);
    for (const [name, solid] of [['plate', plate.solid], ['case', cs.solid]] as const) {
      const vol = K.measureVolume(solid), step = new Uint8Array(await (await (solid as any).blobSTEP()).arrayBuffer());
      const rb = await readBack(step);
      console.log(name, 'faces', (solid as any).faces.length, 'vol', vol.toFixed(1), 'STEP KB', Math.round(step.length / 1024), JSON.stringify(rb));
      expect(rb.ok).toBe(true); expect(rb.open).toBe(0);
      expect(Math.abs(rb.vol / vol - 1)).toBeLessThan(0.002);
    }
    console.log('plate report', JSON.stringify(plate.report), 'case', JSON.stringify(cs.report));
  }, 175000);
});
