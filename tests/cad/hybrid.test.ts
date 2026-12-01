import fs from 'node:fs';
import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate } from '../../src/cad/coasterCad';

it('hybrid patterns', async () => {
  (globalThis as any).__cadLog = (m: string) => fs.appendFileSync('/tmp/hybrid.log', '  ' + m + '\n');
  const K = await kernel(); const ids = (process.env.PATS ?? 'scallop,yagasuri').split(',');
  for (const id of ids) {
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: id, count: 6, depth: 1 };
    const t = performance.now(); let msg = '';
    try { const { solid, report } = buildPlate(K, d); const step = await (solid as any).blobSTEP(); msg = `${report.supported ? 'ok' : 'unsupported: ' + report.reason} laps ${JSON.stringify(report.laps)} loops ${report.loops} vol ${K.measureVolume(solid).toFixed(0)} faces ${(solid as any).faces.length} STEP ${Math.round(step.size / 1024)} KB`; } catch (e) { msg = 'ERR ' + String(e).slice(0, 100); }
    fs.appendFileSync('/tmp/hybrid.log', `${id.padEnd(11)} ${Math.round(performance.now() - t)} ms ${msg}\n`);
  }
}, 900000);
