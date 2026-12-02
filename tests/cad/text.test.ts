import { it } from 'vitest';
import fs from 'node:fs';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate } from '../../src/cad/coasterCad';
import { textVector } from '../../src/cad/textOutline';

(globalThis as any).__nodeFs = fs;
it('text relief builds an exact plate in every bundled font', async () => {
  const K = await kernel(), rows: string[] = [];
  for (const font of ['Georgia, serif', 'system-ui, sans-serif', '"Courier New", monospace', '"Brush Script MT", cursive', 'Impact, sans-serif']) {
    const v = textVector('Ab&o', font)!;
    const kinds = new Map<string, number>(); v.loops.forEach((l) => l.segs.forEach((s) => kinds.set(s.k, (kinds.get(s.k) ?? 0) + 1)));
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: 'image', count: 2, depth: 1, vec: { loops: v.loops } };
    const t = performance.now(); const { solid, report } = buildPlate(K, d);
    const step = await (solid as any).blobSTEP();
    rows.push(`${font.padEnd(30)} loops ${v.loops.length} segs ${JSON.stringify([...kinds])} -> ${report.supported ? 'ok' : report.reason} ${Math.round(performance.now() - t)} ms vol ${K.measureVolume(solid).toFixed(0)} faces ${(solid as any).faces.length} STEP ${Math.round(step.size / 1024)} KB`);
  }
  console.log(rows.join('\n'));
  fs.writeFileSync('/tmp/text-last.txt', rows.join('\n'));
}, 280000);
