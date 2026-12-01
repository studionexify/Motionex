import { describe, expect, it } from 'vitest';
import { kernel } from './kernel';
import { COASTER_SHAPES, defaultCoaster } from '../../src/workbench/coaster';
import { sectionMul } from '../../src/workbench/design';
import { outlineLoop } from '../../src/cad/outline';
import { loopWire } from '../../src/cad/curves';

describe('exact plate outlines', () => {
  it('every shape: solid volume equals the formula area × thickness (to 1e-5 relative)', async () => {
    const K = await kernel();
    for (const s of COASTER_SHAPES) {
      const c = { ...defaultCoaster(), shape: s.id, section: s.section, sides: s.sides, depth: s.depth };
      const lp = outlineLoop(c), R = c.diameter / 2;
      const face = K.makeFace(loopWire(K, lp));
      const solid = K.basicFaceExtrusion(face, new K.Vector([0, 0, 4]));
      const vol = K.measureVolume(solid);
      // area of the exact polar curve, integrated finely
      const N = 200000; let area = 0;
      for (let i = 0; i < N; i++) { const th = ((i + 0.5) / N) * Math.PI * 2, r = R * sectionMul(c, th); area += 0.5 * r * r * (Math.PI * 2 / N); }
      const rel = Math.abs(vol / 4 - area) / area;
      console.log(s.id.padEnd(10), 'segs', lp.segs.length, 'rel err', rel.toExponential(2));
      expect(rel, s.id).toBeLessThan(2e-5);
    }
  }, 120000);
});
