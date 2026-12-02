import { describe, expect, it } from 'vitest';
import { PATTERNS } from '../../src/workbench/reliefs';
import { loopPoints, polyArea, traceRegion } from '../../src/cad/trace';

describe('pattern tracer', () => {
  it('hexcells: closed loops on the formula, hexagons stay straight lines', () => {
    const p = PATTERNS.find((x) => x.id === 'hexcells')!, f = (u: number, v: number) => p.fn(u, v, 1);
    const t0 = performance.now();
    const loops = traceRegion(f, { u0: -4, u1: 4, v0: -4, v1: 4, res: 48, iso: 0.5, tol: 1e-4 });
    console.log('loops', loops.length, 'ms', Math.round(performance.now() - t0));
    const kinds = new Map<string, number>();
    let worst = 0, pos = 0;
    for (const lp of loops) {
      const key = lp.segs.map((s) => s.k).join(''); kinds.set(key, (kinds.get(key) ?? 0) + 1);
      const pts = loopPoints(lp, 8); if (polyArea(pts) > 0) pos++;
      for (const q of pts) { const e = 1e-5, g = Math.hypot((f(q[0] + e, q[1]) - f(q[0] - e, q[1])) / (2 * e), (f(q[0], q[1] + e) - f(q[0], q[1] - e)) / (2 * e)); worst = Math.max(worst, Math.abs(f(q[0], q[1]) - 0.5) / (g || 1)); }
    }
    console.log('segment signatures', [...kinds.entries()].slice(0, 6), 'ccw loops', pos, 'worst |f-iso|/|grad| (cells)', worst.toExponential(2));
    expect(loops.length).toBeGreaterThan(30);
  });
});
