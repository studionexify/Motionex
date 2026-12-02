import { it } from 'vitest';
import { DOMParser as XmlDom } from '@xmldom/xmldom';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate } from '../../src/cad/coasterCad';
import { normaliseLoops, parseSvg } from '../../src/cad/vectorImport';

(globalThis as { DOMParser?: unknown }).DOMParser ??= XmlDom;
it('imported SVG relief builds an exact plate', async () => {
  const K = await kernel();
  const star = Array.from({ length: 10 }, (_, k) => { const r = k % 2 ? 22 : 48, a = (k / 10) * Math.PI * 2 - Math.PI / 2; return `${(50 + r * Math.cos(a)).toFixed(3)},${(50 + r * Math.sin(a)).toFixed(3)}`; }).join(' ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><polygon points="${star}"/><circle cx="50" cy="50" r="9"/><path d="M 8 92 q 10 -14 20 0 t 20 0" fill="none" stroke="black"/></svg>`;
  const v = normaliseLoops(parseSvg(svg), true);
  console.log('loops', v.loops.length, 'notes', v.notes.join('; '));
  for (const mode of ['deboss', 'emboss'] as const) {
    const d = defaultDesign('coaster'); d.coaster!.mode = mode; d.relief = { ...d.relief, kind: 'image', count: 4, depth: 1, vec: v };
    const t = performance.now(); const { solid, report } = buildPlate(K, d);
    const step = await (solid as any).blobSTEP();
    console.log('RESULT', mode, Math.round(performance.now() - t), 'ms', report.supported ? 'ok' : report.reason, 'loops', report.loops, 'vol', K.measureVolume(solid).toFixed(0), 'faces', (solid as any).faces.length, 'STEP KB', Math.round(step.size / 1024));
  }
}, 280000);
