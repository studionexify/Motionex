import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate } from '../../src/cad/coasterCad';

it('smooth patterns build as fitted surfaces', async () => {
  const K = await kernel(); const rows: string[] = [];
  for (const id of ['dimples', 'smocking', 'wavy', 'bumps']) for (const mode of ['deboss', 'emboss'] as const) {
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: id, count: 6, depth: 1 }; d.coaster!.mode = mode;
    const t = performance.now(); let msg = '';
    try { const { solid, report } = buildPlate(K, d); const step = await (solid as any).blobSTEP(); msg = `${report.supported ? 'ok' : 'unsupported: ' + report.reason} laps ${JSON.stringify(report.laps)} vol ${K.measureVolume(solid).toFixed(0)} faces ${(solid as any).faces.length} STEP ${Math.round(step.size / 1024)} KB`; } catch (e) { msg = 'ERR ' + String(e).slice(0, 80); }
    rows.push(`${id.padEnd(9)} ${mode.padEnd(7)} ${Math.round(performance.now() - t)} ms ${msg}`);
  }
  console.log(rows.join('\n'));
}, 280000);
