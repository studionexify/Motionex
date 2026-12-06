// New shapes go through the exact CAD: the STEP re-reads as a solid whose volume matches the mesh (straight segments and the Drop section).
import { describe, expect, it } from 'vitest';
import { defaultDesign, OUTLINES } from '../../src/workbench/design';
import { fitOpening } from '../../src/workbench/fitting';
import { exportSolids } from '../../src/workbench/meshbuild';
import { cadSolids } from '../../src/workbench/cadbuild';
import { writeStep } from '../../src/io/step';
import { kernel } from '../cad/kernel';

const volume = (soup: Float32Array) => {
  let s = 0;
  for (let k = 0; k < soup.length; k += 9) s += soup[k] * (soup[k + 4] * soup[k + 8] - soup[k + 5] * soup[k + 7]) - soup[k + 1] * (soup[k + 3] * soup[k + 8] - soup[k + 5] * soup[k + 6]) + soup[k + 2] * (soup[k + 3] * soup[k + 7] - soup[k + 4] * soup[k + 6]);
  return Math.abs(s / 6);
};
async function cadVolume(d: ReturnType<typeof defaultDesign>) {
  const K = await kernel() as any;
  const shape = await K.importSTEP(new Blob([writeStep(cadSolids(d), 'p') as BlobPart]));
  let cad = 0;
  for (const s of (shape.solids?.length ? shape.solids : [shape])) { const m = s.mesh({ tolerance: 0.05, angularTolerance: 0.2 }); const v = m.vertices, t = m.triangles; const soup = new Float32Array(t.length * 3); for (let i = 0; i < t.length; i++) soup.set([v[t[i] * 3], v[t[i] * 3 + 1], v[t[i] * 3 + 2]], i * 3); cad += volume(soup); }
  return cad;
}
const near = async (d: ReturnType<typeof defaultDesign>) => { const mesh = exportSolids(d).reduce((a, s) => a + volume(s.soup), 0); expect(Math.abs((await cadVolume(d)) - mesh) / mesh).toBeLessThan(0.03); };

describe('new shapes build as exact CAD', () => {
  for (const id of ['ribbed', 'lantern', 'steps']) {
    it(`${id}: straight segments`, async () => { const o = OUTLINES.find((x) => x.id === id)!, d = defaultDesign('vase'); d.profile = structuredClone(o.pts); if (o.h) d.height = o.h; if (o.d) d.maxDiameter = o.d; await near(d); }, 180_000);
  }
  for (const id of ['onion', 'steps', 'pdrum']) {
    it(`pendant ${id}: with its holder seat`, async () => { const o = OUTLINES.find((x) => x.id === id)!, d = defaultDesign('pendant'); d.outline = id; d.profile = structuredClone(o.pts); d.height = o.h!; d.maxDiameter = o.d!; fitOpening(d); await near(d); }, 180_000);
  }
  it('Drop top view', async () => { const d = defaultDesign('vase'); d.section = 'drop'; d.depth = 0.3; await near(d); }, 180_000);
});
