// Side outlines and top-view sections: every preset is a sound profile, per-segment straight lines hold, and the Drop section stays in 1 … 1 - depth.
import { describe, expect, it } from 'vitest';
import { defaultDesign, estimate, OUTLINES, profileR, sectionMul, SECTIONS } from '../../src/workbench/design';

describe('outlines', () => {
  it.each(OUTLINES.map((o) => [o.id, o] as const))('%s: points sorted 0 … 1, widest point exactly 1, estimate runs', (_id, o) => {
    const t = o.pts.map((p) => p.t);
    expect(t[0]).toBe(0); expect(t[t.length - 1]).toBe(1);
    expect(t).toEqual([...t].sort((a, b) => a - b));
    expect(o.pts.every((p) => p.r > 0 && p.r <= 1)).toBe(true);
    expect(Math.max(...o.pts.map((p) => p.r))).toBe(1);
    const fam = o.families[0], d = defaultDesign(fam); d.outline = o.id; d.profile = structuredClone(o.pts); if (o.h) d.height = o.h; if (o.d) d.maxDiameter = o.d;
    for (let i = 0; i <= 50; i++) { const r = profileR(d, i / 50); expect(r).toBeGreaterThan(0.02); expect(r).toBeLessThan(1.1); }
    const e = estimate(d); expect(e.grams).toBeGreaterThan(0); expect(Number.isFinite(e.seconds)).toBe(true);
  });
  it('a straight segment is a line between its points, whatever the smoothing', () => {
    const d = defaultDesign('vase'); d.smoothing = 1;
    d.profile = [{ r: 0.5, t: 0 }, { r: 1, t: 0.5, k: 'line' }, { r: 0.4, t: 1 }];
    expect(profileR(d, 0.75)).toBeCloseTo(1 + (0.4 - 1) * 0.5, 9);   // the segment above the marked point is a line
    expect(profileR(d, 0.5)).toBeCloseTo(1, 9);
    expect(profileR(d, 0.25)).not.toBeCloseTo(0.75, 3);              // the one below it stays curved
    const c = structuredClone(d); delete c.profile[1].k; expect(profileR(c, 0.75)).not.toBeCloseTo(0.7, 3);
  });
  it('Drop section: round tip at 0, radius between 1 and 1 - depth, smooth round the circle', () => {
    expect(SECTIONS.some((s) => s.id === 'drop')).toBe(true);
    for (const depth of [0.1, 0.3, 0.5]) {
      const d = { section: 'drop' as const, sides: 8, depth }; let lo = Infinity, hi = -Infinity, jump = 0, prev = sectionMul(d, 0);
      for (let i = 1; i <= 720; i++) { const m = sectionMul(d, (i / 720) * Math.PI * 2); lo = Math.min(lo, m); hi = Math.max(hi, m); jump = Math.max(jump, Math.abs(m - prev)); prev = m; }
      expect(hi).toBeCloseTo(1, 6); expect(lo).toBeGreaterThanOrEqual(1 - depth - 1e-6); expect(lo).toBeLessThan(1 - depth + 0.01); expect(jump).toBeLessThan(0.06);
    }
  });
});
