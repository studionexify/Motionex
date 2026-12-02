// Diagnostic (STEP_DIAG=1): how long the exact preview takes per family and relief (fit + kernel read + meshing), and the STEP size.
import { it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign, type Family } from '../../src/workbench/design';
import { cadRevolvedMesh, cadRevolvedStepBytes } from '../../src/cad/builtCad';
import { VASE_RELIEFS } from '../../src/cad/allowed';
import { cadSolids } from '../../src/workbench/cadbuild';
import { writeStep } from '../../src/io/step';

it.skipIf(!process.env.STEP_DIAG)('exact preview timing', async () => {
  const K = await kernel();
  for (const fam of ['vase', 'bowl', 'pendant', 'shade'] as Family[]) {
    for (const kind of VASE_RELIEFS) {
      if (fam === 'bowl' && kind === 'rings') continue;
      const d = defaultDesign(fam); if (kind !== 'smooth') d.relief = { ...d.relief, kind: kind as never, count: 24, depth: 1.2 };
      d.name = `${fam}-${kind}`;
      const t0 = Date.now(); const solids = cadSolids(d); const tFit = Date.now() - t0;
      const mb = writeStep(solids, 'p').length / 1048576;
      const t1 = Date.now(); const m = await cadRevolvedMesh(K, d, 'view'); const tMesh = Date.now() - t1;
      console.log('PREVIEW', fam, kind, 'fit', tFit, 'ms; read+mesh', tMesh, 'ms; tris', m.triangles, '; STEP', mb.toFixed(1), 'MB');
    }
  }
}, 3_000_000);
void cadRevolvedStepBytes;
