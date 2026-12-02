// Diagnostic (STEP_DIAG=1): export sizes per design.
import { it } from 'vitest';
import { defaultDesign, type Design } from '../../src/workbench/design';
import { cadSolids } from '../../src/workbench/cadbuild';
import { writeStep } from '../../src/io/step';
const cases: Record<string, (d: Design) => void> = {
  'default vase': () => {},
  'ribbed 60 x1.2': (d) => { d.relief = { ...d.relief, kind: 'ribbed', count: 60, depth: 1.2 }; },
  'wavy 12': (d) => { d.relief = { ...d.relief, kind: 'wavy', count: 12, depth: 3 }; },
  'hexcells 20': (d) => { d.relief = { ...d.relief, kind: 'hexcells', count: 20, depth: 1.5 }; },
  'bubbles 18': (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 18, depth: 2.5 }; },
  'sand 120': (d) => { d.relief = { ...d.relief, kind: 'sand', count: 120, depth: 0.4 }; },
  'hammered 30': (d) => { d.relief = { ...d.relief, kind: 'hammered', count: 30, depth: 1.5 }; },
  'diamond 20': (d) => { d.relief = { ...d.relief, kind: 'diamond', count: 20, depth: 2 }; },
};
it.skipIf(!process.env.STEP_DIAG)('sizes', () => {
  for (const [label, edit] of Object.entries(cases)) {
    const d = defaultDesign('vase'); edit(d); const t0 = Date.now();
    const solids = cadSolids(d); const b = writeStep(solids, 'p');
    console.log('SIZE', label.padEnd(16), (b.length / 1048576).toFixed(1).padStart(8), 'MB', Date.now() - t0, 'ms');
  }
}, 900_000);
