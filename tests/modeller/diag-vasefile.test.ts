// Diagnostic (STEP_DIAG=1): what each format of a vase really contains when written through the CAD kernel path.
import { it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign, type Design } from '../../src/workbench/design';
import { cadRevolvedExportSolids, cadRevolvedStepBytes } from '../../src/cad/builtCad';
import { writeModel, type ModelFormat } from '../../src/io/modelexport';
const cases: Record<string, (d: Design) => void> = {
  'default vase': () => {},
  'ribbed 60': (d) => { d.relief = { ...d.relief, kind: 'ribbed', count: 60, depth: 1.2 }; },
  'wavy 12': (d) => { d.relief = { ...d.relief, kind: 'wavy', count: 12, depth: 3 }; },
};
it.skipIf(!process.env.STEP_DIAG)('vase files', async () => {
  const K = await kernel();
  for (const [label, edit] of Object.entries(cases)) {
    const d = defaultDesign('vase'); edit(d); const t0 = Date.now();
    const solids = await cadRevolvedExportSolids(K, d);
    const tris = solids.reduce((a, s) => a + s.soup.length / 9, 0);
    const out: string[] = [];
    for (const f of ['stl', '3mf', 'obj'] as ModelFormat[]) { const r = await writeModel(solids, f as never, 'v'); out.push(`${f} ${(r.data.length / 1048576).toFixed(1)}MB`); }
    const step = await cadRevolvedStepBytes(K, d, 'v');
    console.log('VASEFILE', label.padEnd(14), 'solids', solids.length, 'triangles', tris, '|', out.join(' '), '| step', (step.length / 1048576).toFixed(1) + 'MB', '|', Date.now() - t0, 'ms');
  }
}, 900_000);
