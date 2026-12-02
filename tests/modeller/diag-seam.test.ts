// Diagnostic (STEP_DIAG=1): do the fitted patches of a wall agree along their shared boundaries?
import { it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { cadSolids } from '../../src/workbench/cadbuild';
import { boundary } from '../../src/io/bspline';
it.skipIf(!process.env.STEP_DIAG)('seams', () => {
  for (const [label, tol] of [['bubbles tol .01', 0.01]] as const) {
    const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: 'bubbles', count: 18, depth: 2.5 };
    const t0 = Date.now(); const [s] = cadSolids(d, 'all', tol);
    const bs = s.faces.filter((f) => f.surf.kind === 'bspline' && f.sense).map((f) => (f.surf as { s: Parameters<typeof boundary>[0] }).s);
    // outer faces come first: Kz * Kp with Kp = 4
    const Kp = 4, Kz = bs.length / Kp;
    let worst = 0, worstU = 0;
    for (let i = 0; i + 1 < Kz; i++) for (let j = 0; j < Kp; j++) {
      const a = boundary(bs[i * Kp + j], 'v1'), b = boundary(bs[(i + 1) * Kp + j], 'v0');
      const same = a.ctrl.length === b.ctrl.length; let m = 0;
      if (same) for (let k = 0; k < a.ctrl.length; k++) m = Math.max(m, Math.abs(a.ctrl[k] - b.ctrl[k]));
      else m = -1;
      worst = Math.max(worst, m);
      if (!same) console.log(label, 'seam', i, j, 'ctrl count differs', a.ctrl.length, b.ctrl.length);
    }
    for (let i = 0; i < Kz; i++) for (let j = 0; j + 1 < Kp; j++) {
      const a = boundary(bs[i * Kp + j], 'u1'), b = boundary(bs[i * Kp + j + 1], 'u0');
      if (a.ctrl.length !== b.ctrl.length) { console.log(label, 'vseam', i, j, 'ctrl count differs', a.ctrl.length, b.ctrl.length); continue; }
      let m = 0; for (let k = 0; k < a.ctrl.length; k++) m = Math.max(m, Math.abs(a.ctrl[k] - b.ctrl[k])); worstU = Math.max(worstU, m);
    }
    console.log(label, 'outer bands', Kz, 'worst horizontal-seam ctrl diff', worst.toExponential(2), 'worst vertical-seam diff', worstU.toExponential(2), 'ms', Date.now() - t0);
  }
}, 600_000);
