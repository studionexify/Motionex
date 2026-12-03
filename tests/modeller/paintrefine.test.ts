// Refined paint: colour edges follow the stroke, not the triangles, and the mesh stays closed.
import { describe, expect, it } from 'vitest';
import { exportSolids } from '../../src/workbench/meshbuild';
import { edgeReport, weld } from '../../src/io/modelexport';
import { defaultPaint } from '../../src/workbench/paint';
import { make, reg } from './paintlib';

const tri = (s: Float32Array) => s.length / 9;

describe('paint refinement on export', () => {
  for (const fam of ['coaster', 'vase'] as const) {
    it(`${fam}: strokes add triangles only along the colour edge and the mesh stays closed`, () => {
      const d = make(fam); d.paint = defaultPaint();
      const plain = exportSolids(make(fam)), base = plain.reduce((a, s) => a + tri(s.soup), 0), openBase = plain.map((s) => edgeReport(weld(s.soup)));
      d.paint.regions.push(fam === 'coaster' ? reg(d, 'band', 2, { from: 7.3, to: 11.7 }) : reg(d, 'stripes', 2, { count: 5 }));
      const out = exportSolids(d), n = out.reduce((a, s) => a + tri(s.soup), 0);
      expect(n).toBeGreaterThan(base);
      expect(n).toBeLessThan(base * 3);
      out.forEach((s, i) => {
        const r = edgeReport(weld(s.soup));
        expect(r.open, `${s.name} open edges`).toBe(openBase[i].open);
        expect(r.nonManifold, `${s.name} non-manifold`).toBeLessThanOrEqual(openBase[i].nonManifold);
        expect(s.slots?.length).toBe(tri(s.soup));
      });
    }, 120_000);
  }
});
