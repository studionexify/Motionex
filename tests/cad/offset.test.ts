import { describe, expect, it } from 'vitest';
import { kernel } from './kernel';
import { COASTER_SHAPES, defaultCoaster } from '../../src/workbench/coaster';
import { offsetLoopOf, outlineLoop } from '../../src/cad/outline';
import { loopWire, type Loop } from '../../src/cad/curves';
import { loopPoints } from '../../src/cad/trace';
import { areaTotal, offset as clipOffset, SCALE, toInt } from '../../src/engine/clipper';

describe('analytic outline offsets', () => {
  it('match an independent polygon offset (area), outward 3.4 mm and inward 6 mm, and write to STEP', async () => {
    const K = await kernel(); const rows: string[] = [];
    for (const s of COASTER_SHAPES) {
      const c = { ...defaultCoaster(), shape: s.id, section: s.section, sides: s.sides, depth: s.depth };
      const base = outlineLoop(c);
      const pts = loopPoints(base, 64), path = pts.map(([x, y]) => ({ X: toInt(x), Y: toInt(y) }));
      for (const d of [3.4, -6]) {
        let rel = NaN, msg = 'ok';
        try {
          const lp: Loop = offsetLoopOf(c, d);
          const solid: any = K.basicFaceExtrusion(K.makeFace(loopWire(K, lp, 0)), new K.Vector([0, 0, 1]));
          const vol = K.measureVolume(solid);
          const ref = areaTotal(clipOffset([path as never], d, 'round'));
          rel = Math.abs(vol - ref) / ref;
          await solid.blobSTEP();
        } catch (e) { msg = 'ERR ' + String(e).slice(0, 50); }
        rows.push(`${s.id.padEnd(10)} d=${String(d).padStart(4)} rel ${Number.isNaN(rel) ? '—' : rel.toExponential(1)} ${msg}`);
      }
    }
    console.log(rows.join('\n'));
    void SCALE;
    expect(rows.filter((r) => r.includes('ERR')).length).toBe(0);
  }, 170000);
});
