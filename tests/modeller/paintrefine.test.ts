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

describe('horizontal brush on a flat floor', () => {
  it('a bowl floor takes a concentric ring at the click radius, not nothing', async () => {
    const { meshOf, paintWith, brush: b, tally } = await import('./paintlib');
    const m = meshOf(make('bowl')), floor = m.tris.filter((t) => t.n[2] > 0.95 && t.side !== 'rim' && t.c[2] < 12).sort((x, y) => Math.hypot(...x.c.slice(0, 2)) - Math.hypot(...y.c.slice(0, 2)));
    const f = floor[Math.floor(floor.length / 2)], rad = Math.hypot(f.c[0], f.c[1]);
    const slots = paintWith(m, [b(m.d, 2, { r: 2, p: [...f.c, 0, 0, 1], v: 'ring' })]), t = tally(m, slots);
    expect(t.total).toBeGreaterThan(0);
    m.tris.forEach((tr, i) => { if (slots[i] === 2) expect(Math.abs(Math.hypot(tr.c[0], tr.c[1]) - rad)).toBeLessThanOrEqual(2 + 1e-6); });
  });
});
