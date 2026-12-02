import { describe, expect, it } from 'vitest';
import { EXPORT_BUDGET, EXPORT_LADDER, exportRung } from '../../src/cad/coasterMesh';

describe('export detail', () => {
  it('fast is never finer than standard, and standard never finer than fine', () => {
    for (const n0 of [500, 5_000, 20_000, 60_000, 300_000]) {
      const f = exportRung(n0, 'fast'), s = exportRung(n0, 'standard'), x = exportRung(n0, 'fine');
      expect(f).toBeLessThanOrEqual(s); expect(s).toBeLessThanOrEqual(x);
    }
  });
  it('a simple part gets the finest rung, a dense one the coarsest', () => {
    expect(exportRung(100, 'fast')).toBe(EXPORT_LADDER.length - 1);
    expect(exportRung(EXPORT_BUDGET.fast * 2, 'fast')).toBe(0);
  });
  it('the predicted count at the chosen rung fits the budget', () => {
    for (const d of ['fast', 'standard', 'fine'] as const) for (const n0 of [1_000, 10_000, 40_000, 100_000]) {
      const r = exportRung(n0, d);
      if (r > 0) expect(n0 * (EXPORT_LADDER[0][0] / EXPORT_LADDER[r][0])).toBeLessThanOrEqual(EXPORT_BUDGET[d]);
    }
  });
});
