// Diagnostic (STEP_DIAG=1 OUT_DIR=...): writes every format of several designs through the real export pipeline, for checking with other readers.
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { kernel } from '../cad/kernel';
import { defaultDesign, type Design } from '../../src/workbench/design';
import { cadExportSolids, cadFamily, cadRevolvedExportSolids, cadRevolvedStepBytes, cadStepBytes } from '../../src/cad/builtCad';
import { checkExportFile, writeModel, type ModelFormat } from '../../src/io/modelexport';
import { defaultPaint, newRegion } from '../../src/workbench/paint';
import { exportName } from '../../src/workbench/naming';

const FORMATS: ModelFormat[] = ['step', 'stl', 'stl-ascii', '3mf', 'obj', 'ply', 'amf'];
const paint = (d: Design) => { d.paint = defaultPaint(); const a = newRegion('band', d, 2); a.from = 20; a.to = 60; const s = newRegion('stripes', d, 3); s.count = 10; const b = newRegion('brush', d, 4); b.strokes = [{ r: 12, part: 'piece', p: [d.maxDiameter / 2 * 0.8, 0, d.height * 0.5, 1, 0, 0] }]; d.paint.regions = [a, s, b]; };
const cases: Record<string, (d: Design) => void> = {
  'vase-smooth': () => {},
  'vase-ribbed60': (d) => { d.relief = { ...d.relief, kind: 'ribbed', count: 60, depth: 1.2 }; },
  'vase-wavy12': (d) => { d.relief = { ...d.relief, kind: 'wavy', count: 12, depth: 3 }; },
  'vase-painted': (d) => paint(d),
  'bowl-smooth': () => {},
  'coaster-set': (d) => { d.coaster!.count = 2; d.coaster!.caseOn = true; },
  'coaster-painted': (d) => { d.coaster!.count = 2; d.coaster!.caseOn = true; paint(d); d.paint!.regions[2].strokes![0].part = 'plate-1'; d.paint!.regions[2].strokes![0].p = [0, 0, d.coaster!.thickness, 0, 0, 1]; },
};
it.skipIf(!process.env.STEP_DIAG)('all formats', async () => {
  const out = process.env.OUT_DIR!; fs.mkdirSync(out, { recursive: true });
  const K = await kernel();
  for (const [label, edit] of Object.entries(cases)) {
    const fam = label.split('-')[0] as 'vase' | 'bowl' | 'coaster';
    const d = defaultDesign(fam); edit(d); const t0 = Date.now();
    const revolved = !cadFamily(d);
    const solids = revolved ? await cadRevolvedExportSolids(K, d) : cadExportSolids(K, d, 'all');
    for (const fmt of FORMATS.filter((x) => x !== 'stpz')) {   // (the gzip STEP is the STEP above, compressed in the viewport)
      const base = exportName(d);
      let f: { name: string; data: Uint8Array };
      if (fmt === 'step') f = { name: `${base}.step`, data: revolved ? await cadRevolvedStepBytes(K, d, base) : await cadStepBytes(K, d, 'all') };
      else f = await writeModel(solids, fmt, base, d.paint ? { palette: d.paint.palette } : undefined);
      const bad = checkExportFile(fmt, f);
      const file = path.join(out, `${label}__${fmt}${fmt === 'stl-ascii' ? '.ascii.stl' : '.' + f.name.split('.').pop()}`);
      fs.writeFileSync(file, f.data);
      console.log('WROTE', label.padEnd(16), fmt.padEnd(9), (f.data.length / 1048576).toFixed(1).padStart(7), 'MB', bad ? `CHECK FAILED: ${bad}` : 'check ok', '|', f.name);
    }
    console.log('CASE', label, 'tris', solids.reduce((a, s) => a + s.soup.length / 9, 0), 'solids', solids.length, Date.now() - t0, 'ms');
  }
}, 3_000_000);
