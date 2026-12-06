import { describe, it, expect } from 'vitest';
import { offers, relieflistAllowed } from '../../src/cad/allowed';
import { PATTERNS } from '../../src/workbench/reliefs';
import { defaultDesign } from '../../src/workbench/design';

describe('mesh-only reliefs', () => {
  it('vase family offers every relief, exact CAD only for the surveyed ones', () => {
    for (const id of ['lobes', 'origami', 'lowpoly', 'ringstep']) expect(offers('vase', id)).toBe(true);
    const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: 'lobes' };
    expect(relieflistAllowed(d)).toMatch(/mesh only/);
    d.relief.kind = 'ribbed'; expect(relieflistAllowed(d)).toBeNull();
  });
  it('new fields stay in 0..1 and are finite', () => {
    for (const p of PATTERNS.filter((x) => x.group === 'Sculpted forms'))
      for (let i = 0; i < 400; i++) { const y = p.fn(Math.random() * 6, Math.random() * 6, 3); expect(y, p.id).toBeGreaterThanOrEqual(-1e-9); expect(y, p.id).toBeLessThanOrEqual(1 + 1e-9); }
  });
});

import { fittingOf, fittingWarnings, holeDia, fitOpening, seatOf } from '../../src/workbench/fitting';
import { buildMesh } from '../../src/workbench/meshbuild';
describe('LED kit seat', () => {
  it('sizes the hole from the tube and builds', () => {
    const d = defaultDesign('pendant'); d.fitting = { ...fittingOf(d), seat: 'led', ledTube: 20 }; fitOpening(d);
    expect(holeDia(fittingOf(d))).toBeCloseTo(20.3);
    expect(seatOf(d)?.holeR).toBeCloseTo(10.15);
    expect(() => fittingWarnings(d)).not.toThrow();
    expect(buildMesh(d, 'quick').position.length).toBeGreaterThan(0);
  });
});
