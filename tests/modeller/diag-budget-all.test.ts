// Diagnostic (STEP_DIAG=1): triangle count of every relief the vase offers, at its defaults and at double the count and depth.
import { it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign, RELIEFS } from '../../src/workbench/design';
import { VASE_RELIEFS } from '../../src/cad/allowed';
import { cadRevolvedExportSolids } from '../../src/cad/builtCad';
it.skipIf(!process.env.STEP_DIAG)('budget all', async () => {
  const K = await kernel();
  for (const id of VASE_RELIEFS.filter((x) => x !== 'smooth')) {
    const base = RELIEFS.find((r) => r.id === id);
    for (const [label, cm, dm] of [['default', 1, 1], ['count x2 depth x2', 2, 2]] as const) {
      const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: id, count: Math.round((base?.count ?? 12) * cm), depth: (base?.depth ?? 1.5) * dm };
      const t0 = Date.now();
      try { const s = await cadRevolvedExportSolids(K, d); const tris = s.reduce((a, x) => a + x.soup.length / 9, 0); console.log('TRIS', id.padEnd(13), label.padEnd(18), String(tris).padStart(8), 'tris', ((tris * 50 + 84) / 1048576).toFixed(1).padStart(6), 'MB stl', Math.round((Date.now() - t0) / 1000), 's'); }
      catch (e) { console.log('TRIS', id, label, 'ERROR', String((e as Error).message).slice(0, 100)); }
    }
  }
}, 3_000_000);
