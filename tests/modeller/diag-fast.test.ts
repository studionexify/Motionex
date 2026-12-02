// Diagnostic (STEP_DIAG=1): build time vs meshing time and triangle counts for each export detail.
import { it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign } from '../../src/workbench/design';
import { cadRevolvedExportSolids } from '../../src/cad/builtCad';
import type { ExportDetail } from '../../src/cad/coasterMesh';
it.skipIf(!process.env.STEP_DIAG)('fast export timing', async () => {
  const K = await kernel();
  for (const [label, kind, count, depth] of [['ribbed60', 'ribbed', 60, 1.2], ['rings', 'rings', 24, 1.5]] as const) {
    for (const detail of ['fast', 'standard', 'fine'] as ExportDetail[]) {
      const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: kind as never, count, depth };
      const t0 = Date.now(); const s = await cadRevolvedExportSolids(K, d, detail);
      console.log('FAST', label, detail, s.reduce((a, x) => a + x.soup.length / 9, 0), 'tris', Date.now() - t0, 'ms');
    }
  }
}, 1_800_000);
