import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate } from '../../src/cad/coasterCad';

it('sample patterns build as exact solids', async () => {
  const K = await kernel(); const rows: string[] = [];
  for (const id of ['hexcells', 'uroko', 'kikko', 'voronoi', 'hexdomes', 'studs', 'crosshatch', 'meander']) for (const mode of ['deboss', 'emboss'] as const) {
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: id, count: 6, depth: 1 }; d.coaster!.mode = mode;
    const t = performance.now(); let msg = '';
    try { const { solid, report } = buildPlate(K, d); const v = K.measureVolume(solid); await (solid as any).blobSTEP(); msg = `${report.supported ? 'ok' : 'unsupported: ' + report.reason} loops ${report.loops} vol ${v.toFixed(0)} faces ${(solid as any).faces.length}`; } catch (e) { msg = 'ERR ' + String(e).slice(0, 60); }
    rows.push(`${id.padEnd(11)} ${mode.padEnd(7)} ${Math.round(performance.now() - t)} ms  ${msg}`);
  }
  console.log(rows.join('\n'));
}, 280000);
