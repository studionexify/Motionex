import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { fittingOf } from '../../src/workbench/fitting';
import { buildStand } from '../../src/workbench/stand';
import { exportSolids } from '../../src/workbench/meshbuild';

const stand = (joint?: 'collar' | 'press', shoulder?: number) => {
  const d = defaultDesign('shade'); d.part = 'stand'; d.fitting = { ...fittingOf(d), joint, shoulder }; return { d, m: buildStand(d)! };
};
describe('stand joint', () => {
  it('press-fit spigot is 0.4 mm larger in radius than the collar one (0.3 gap → 0.1 interference)', () => {
    expect(stand('press').m.rim - stand('collar').m.rim).toBeCloseTo(0.4, 5);
  });
  it('shoulder angle sets the seat cone height and warns past 45°', () => {
    const s30 = stand('collar', 30).m, s45 = stand('collar', 45).m, s60 = stand('collar', 60).m;
    expect(s30.deck).toBeGreaterThan(s45.deck); expect(s45.deck).toBeGreaterThan(s60.deck);
    expect(s60.warnings.join()).toMatch(/support/); expect(s45.warnings.join()).not.toMatch(/shoulder/);
  });
  it('every variant still exports a stand solid', () => {
    for (const [j, a] of [['press', 45], ['collar', 20], ['collar', 70]] as const) expect(exportSolids(stand(j, a).d)[0].soup.length).toBeGreaterThan(900);
  });
});
