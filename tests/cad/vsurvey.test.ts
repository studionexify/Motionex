import fs from 'node:fs';
import { it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { cadSolids, lastReport } from '../../src/workbench/cadbuild';
import { cadStats, writeStep } from '../../src/io/step';
import { RELIEFS } from '../../src/workbench/design';

it('vase relief survey', () => {
  const out = '/tmp/vsurvey.jsonl'; fs.writeFileSync(out, '');
  for (const r of RELIEFS) for (const side of ['outside', 'both'] as const) {
    const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: r.id, count: r.count || 12, depth: r.depth || 1, side };
    const t = performance.now(); let rec: Record<string, unknown>;
    try { const s = cadSolids(d), st = cadStats(s), bytes = writeStep(s, 'x').length; rec = { id: r.id, side, dev: +lastReport.items[0].dev.toFixed(4), ctrl: st.controlPoints, faces: st.faces, stepKB: Math.round(bytes / 1024), ms: Math.round(performance.now() - t) }; }
    catch (e) { rec = { id: r.id, side, err: String(e).slice(0, 60) }; }
    fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  }
}, 900000);
