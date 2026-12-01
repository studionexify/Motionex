import { describe, expect, it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { PATTERNS } from '../../src/workbench/reliefs';
import { buildPlate } from '../../src/cad/coasterCad';

// Edited patterns (rotate, swirl, cell height, slant) must still build exact, valid solids and change the shape.
describe('edited coaster patterns', () => {
  for (const kind of ['hexcells', 'star8', 'weave']) {
    it(`${kind}: rotate + swirl + stretch`, async () => {
      const K = await kernel();
      const pat = PATTERNS.find((x) => x.id === kind)!;
      const mk = (e: object) => { const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind, count: pat.count, depth: pat.depth, ...e }; try { return buildPlate(K, d); } catch (x) { throw new Error(`${JSON.stringify(e)}: ${String((x as Error)?.message ?? (x as { getMessage?: () => string }).getMessage?.() ?? x)}`); } };
      const a = mk({}), b = mk({ rot: 20, swirl: 6, aspect: 1.3, slant: 10 });
      expect(a.report.supported && b.report.supported).toBe(true);
      const va = K.measureVolume(a.solid), vb = K.measureVolume(b.solid);
      console.log(kind, 'plain', va.toFixed(1), 'edited', vb.toFixed(1), 'ms', Math.round(b.report.ms));
      expect(vb).toBeGreaterThan(0); expect(Math.abs(va - vb)).toBeGreaterThan(0.01);
    }, 240000);
  }
});
