import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { cadBuiltMesh, cadExportSolids, cadStepBytes } from '../../src/cad/builtCad';
import { edgeReport, weld } from '../../src/io/modelexport';

const require = createRequire(import.meta.url);
describe('CAD coaster set', () => {
  it('view mesh, mesh exports and STEP all come from the same solids', async () => {
    const K = await kernel(), d = defaultDesign('coaster'); d.coaster!.count = 3;
    const t0 = performance.now();
    const view = cadBuiltMesh(K, d, 'view'); console.log('view tris', view.triangles, 'edge segs', view.edges.length / 6, 'ranges', view.ranges!.map((r) => r.part).join(','), Math.round(performance.now() - t0), 'ms');
    const solids = cadExportSolids(K, d, 'all');
    console.log('export parts', solids.map((s) => `${s.name}:${s.soup.length / 9}`).join(' '));
    for (const s of solids) { const r = edgeReport(weld(s.soup)); console.log(s.name, 'open', r.open, 'nonManifold', r.nonManifold); expect(r.nonManifold).toBe(0); expect(r.open, s.name + ' open').toBe(0); }
    const step = await cadStepBytes(K, d, 'all'); const occt = await require('occt-import-js')();
    const rd = occt.ReadStepFile(step, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.1 });
    console.log('STEP KB', Math.round(step.length / 1024), 'bodies', rd.meshes.length, rd.meshes.map((m: any) => m.name).join(','));
    expect(rd.success).toBe(true); expect(rd.meshes.length).toBe(4);
  }, 175000);
});
