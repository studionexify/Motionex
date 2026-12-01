import { it } from 'vitest';
import { defaultDesign, type Design } from '../../src/workbench/design';
import { cadSolids, lastReport } from '../../src/workbench/cadbuild';
import { cadStats } from '../../src/io/step';

it('revolved sections: deviation from the formula and size', () => {
  const rows: string[] = [];
  const cases: [string, (d: Design) => void][] = [
    ['flower + narrow top', (d) => { d.section = 'flower'; d.sides = 6; d.narrowTop = 0.3; }],
    ['petal', (d) => { d.section = 'petal'; d.sides = 8; }],
    ['fluted', (d) => { d.section = 'fluted'; d.sides = 12; }],
    ['star', (d) => { d.section = 'star'; d.sides = 7; }],
    ['round', () => {}],
    ['wavy both sides', (d) => { d.relief = { ...d.relief, kind: 'wavy', count: 12, depth: 3, side: 'both' }; }],
    ['bubbles', (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 18, depth: 2.5 }; }],
    ['ribbed', (d) => { d.relief = { ...d.relief, kind: 'ribbed', count: 40, depth: 1.5 }; }],
    ['hexcells (sharp)', (d) => { d.relief = { ...d.relief, kind: 'hexcells', count: 14, depth: 1.5 }; }],
  ];
  for (const [name, edit] of cases) {
    const d = defaultDesign('vase'); edit(d);
    const t = performance.now(); const s = cadSolids(d); const st = cadStats(s);
    rows.push(`${name.padEnd(20)} dev ${lastReport.items[0].dev.toFixed(4)} mm  ctrl ${st.controlPoints}  faces ${st.faces}  ${Math.round(performance.now() - t)} ms`);
  }
  console.log(rows.join('\n'));
}, 280000);
