// Diagnostic, not a regression test: where does the STEP read-back have open edges? Run with STEP_DIAG=1 npx vitest run tests/modeller/diag-step.test.ts
import { createRequire } from 'node:module';
import { it } from 'vitest';
import { defaultDesign, type Design } from '../../src/workbench/design';
import { cadSolids, lastReport } from '../../src/workbench/cadbuild';
import { writeStep } from '../../src/io/step';
import { weld } from '../../src/io/modelexport';
const require = createRequire(import.meta.url);
async function open(d: Design, label: string) {
  const occt = await require('occt-import-js')();
  const t0 = Date.now(); const solids = cadSolids(d, 'all', process.env.STEP_TOL ? +process.env.STEP_TOL : undefined); const bytes = writeStep(solids, 'p');
  const r = occt.ReadStepFile(bytes, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: process.env.STEP_DEFL ? +process.env.STEP_DEFL : 0.0005, angularDeflection: 0.05 });
  for (const m of r.meshes) {
    const p = m.attributes.position.array as number[], ix = m.index.array as number[];
    const soup = Float32Array.from({ length: ix.length * 3 }, (_, k) => p[ix[Math.floor(k / 3)] * 3 + (k % 3)]);
    const w = weld(soup); const nv = w.verts.length / 3, e = new Map<number, number>();
    const add = (a: number, b: number) => { const k = a < b ? a * nv + b : b * nv + a; e.set(k, (e.get(k) ?? 0) + 1); };
    for (let t = 0; t < w.tris.length; t += 3) { add(w.tris[t], w.tris[t + 1]); add(w.tris[t + 1], w.tris[t + 2]); add(w.tris[t + 2], w.tris[t]); }
    const zs: number[] = [], ang: number[] = [], rad: number[] = [];
    for (const [k, c] of e) if (c === 1) { const a = Math.floor(k / nv), b = k % nv; const x = (w.verts[a * 3] + w.verts[b * 3]) / 2, y = (w.verts[a * 3 + 1] + w.verts[b * 3 + 1]) / 2, z = (w.verts[a * 3 + 2] + w.verts[b * 3 + 2]) / 2; zs.push(z); ang.push(Math.round((Math.atan2(y, x) * 180) / Math.PI)); rad.push(Math.hypot(x, y)); }
    const hist = (v: number[], bin: number) => { const h = new Map<number, number>(); for (const x of v) h.set(Math.round(x / bin) * bin, (h.get(Math.round(x / bin) * bin) ?? 0) + 1); return [...h].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, c]) => `${k}:${c}`).join(' '); };
    console.log(label, 'faces', m.brep_faces?.length, 'open', zs.length, '| z', hist(zs, 5), '| angle', hist(ang, 10), '| rad', hist(rad, 5), '| ms', Date.now() - t0, '| dev', lastReport.items.map((x) => x.dev.toFixed(3)).join(','));
  }
}
const cases: Record<string, (d: Design) => void> = {
  flower: (d) => { d.section = 'flower'; d.sides = 6; },
  'narrow only': (d) => { d.narrowTop = 0.3; },
  'flower narrow': (d) => { d.section = 'flower'; d.sides = 6; d.narrowTop = 0.3; },
  bubbles: (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 18, depth: 2.5 }; },
  'bubbles small': (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 6, depth: 2.5 }; },
  petal: (d) => { d.section = 'petal'; d.sides = 6; },
  fluted: (d) => { d.section = 'fluted'; d.sides = 8; },
};
for (const [label, edit] of Object.entries(cases)) it.skipIf(!process.env.STEP_DIAG)(`diag ${label}`, async () => { const d = defaultDesign('vase'); edit(d); await open(d, label); }, 900_000);
