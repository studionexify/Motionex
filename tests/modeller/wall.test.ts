// Wall thickness along the height: the inner surface follows the profile in the view mesh, so the exports (and the fitted CAD, which reads the same surface) follow it too.
import { describe, expect, it } from 'vitest';
import { defaultDesign, floorOf, makeInner, MIN_WALL, wallAt } from '../../src/workbench/design';
import { exportSolids } from '../../src/workbench/meshbuild';
import { applyStand } from '../../src/workbench/stand';
import { cadSolids } from '../../src/workbench/cadbuild';
import { writeStep } from '../../src/io/step';
import { kernel } from '../cad/kernel';

const volume = (soup: Float32Array) => {
  let s = 0;
  for (let k = 0; k < soup.length; k += 9) s += soup[k] * (soup[k + 4] * soup[k + 8] - soup[k + 5] * soup[k + 7]) - soup[k + 1] * (soup[k + 3] * soup[k + 8] - soup[k + 5] * soup[k + 6]) + soup[k + 2] * (soup[k + 3] * soup[k + 7] - soup[k + 4] * soup[k + 6]);
  return Math.abs(s / 6);
};

describe('wall profile', () => {
  it('no profile: the single wall everywhere; with points: exact at the points, eased between, never below the minimum', () => {
    const d = defaultDesign('vase'); d.wall = 1.5;
    expect(wallAt(d, 0)).toBe(1.5); expect(wallAt(d, 0.7)).toBe(1.5);
    d.wallProfile = [{ t: 0, w: 3 }, { t: 1, w: 1 }];
    expect(wallAt(d, 0)).toBeCloseTo(3, 6); expect(wallAt(d, 1)).toBeCloseTo(1, 6); expect(wallAt(d, 0.5)).toBeCloseTo(2, 6);
    expect(wallAt(d, 0.25)).toBeGreaterThan(2); expect(wallAt(d, 0.25)).toBeLessThan(3);
    d.wallProfile = [{ t: 0, w: 0.01 }]; expect(wallAt(d, 0.5)).toBe(MIN_WALL);
    d.wallProfile = [{ t: 1, w: 2 }, { t: 0, w: 4 }]; expect(wallAt(d, 0)).toBeCloseTo(4, 6);   // unsorted points are read in height order
  });
  it('the inner surface moves by exactly the change in thickness', () => {
    const flat = defaultDesign('vase'), prof = defaultDesign('vase'); flat.wall = prof.wall = 1.5; prof.wallProfile = [{ t: 0, w: 3 }, { t: 1, w: 1 }];
    const a = makeInner(flat), b = makeInner(prof), H = flat.height;
    expect(a(0, 0) - b(0, 0)).toBeCloseTo(3 - 1.5, 6);
    expect(a(H, 0) - b(H, 0)).toBeCloseTo(1 - 1.5, 6);
  });
  it('a thicker base holds more material, and the base thickness setting is used', () => {
    const flat = defaultDesign('vase'), thick = defaultDesign('vase'); thick.wallProfile = [{ t: 0, w: flat.wall * 2.5 }, { t: 0.4, w: flat.wall }, { t: 1, w: flat.wall }];
    const v = (d: typeof flat) => exportSolids(d).reduce((a, s) => a + volume(s.soup), 0);
    expect(v(thick)).toBeGreaterThan(v(flat) * 1.02);
    const f = defaultDesign('vase'); f.floorThickness = 5; expect(floorOf(f)).toBe(5);
    const g = defaultDesign('vase'); expect(floorOf(g)).toBeCloseTo(Math.min(g.height * 0.3, g.wall * 0.6 + 1.2), 9);
  });
  it('the exact CAD follows the profile: the STEP re-reads as a closed solid whose volume matches the mesh', async () => {
    const d = defaultDesign('vase'); d.wallProfile = [{ t: 0, w: d.wall * 2.5 }, { t: 0.4, w: d.wall }, { t: 1, w: d.wall }];
    const K = await kernel() as any;
    const shape = await K.importSTEP(new Blob([writeStep(cadSolids(d), 'p') as BlobPart]));
    let cad = 0;
    for (const s of (shape.solids?.length ? shape.solids : [shape])) { const m = s.mesh({ tolerance: 0.05, angularTolerance: 0.2 }); const v = m.vertices, t = m.triangles; const soup = new Float32Array(t.length * 3); for (let i = 0; i < t.length; i++) soup.set(v.slice(t[i] * 3, t[i] * 3 + 3), i * 3); cad += volume(soup); }
    const mesh = exportSolids(d).reduce((a, s) => a + volume(s.soup), 0);
    expect(Math.abs(cad - mesh) / mesh).toBeLessThan(0.03);
  }, 120_000);
  it('stand: the wall setting thickens a pedestal; unset keeps the old automatic wall', () => {
    const mk = (w?: number) => { const d = defaultDesign('shade'); d.part = 'stand'; applyStand(d.fitting!, 'drum'); d.fitting!.standWall = w; return exportSolids(d).reduce((a, s) => a + volume(s.soup), 0); };
    const auto = mk(undefined), thick = mk(7), thin = mk(1.4);
    expect(thick).toBeGreaterThan(auto * 1.05); expect(thin).toBeLessThan(auto);
  }, 120_000);
});
