import { describe, expect, it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { PATTERNS } from '../../src/workbench/reliefs';
import { buildPlate } from '../../src/cad/coasterCad';

// Which pattern edits still build an exact, valid coaster plate. Each case reports support, time and volume.
const CASES: [string, object][] = [
  ['star8', { rot: 20 }],
  ['interference', { rot: 20, swirl: 6, aspect: 1.3, slant: 10 }],
];
describe('edited coaster patterns', () => {
  for (const [kind, e] of CASES) {
    it(`${kind} ${JSON.stringify(e)}`, async () => {
      const K = await kernel(), pat = PATTERNS.find((x) => x.id === kind)!;
      const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind, count: pat.count, depth: pat.depth, ...e };
      const t0 = Date.now(); let out = '';
      try { const r = buildPlate(K, d); out = `supported=${r.report.supported} reason=${r.report.reason ?? ''} vol=${K.measureVolume(r.solid).toFixed(1)}`; } catch (x) { out = `THREW ${String((x as Error)?.message ?? x)}`; }
      console.log('RESULT', kind, JSON.stringify(e), out, `${Math.round((Date.now() - t0) / 1000)}s`);
      expect(out).toContain('supported=true');
    }, 400000);
  }
});
