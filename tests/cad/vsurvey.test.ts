import fs from 'node:fs';
import { it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { cadSolids, lastReport } from '../../src/workbench/cadbuild';
import { cadStats, writeStep } from '../../src/io/step';
import { ALL_RELIEFS } from '../../src/workbench/design';

it('vase relief survey', () => {
  const out = process.env.OUT ?? '/tmp/vsurvey.jsonl'; fs.writeFileSync(out, '');
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const r of ALL_RELIEFS) for (const side of ['outside'] as const) {
    if (only && !only.includes(r.id)) continue;
    const d = defaultDesign((process.env.FAMILY as 'vase') ?? 'vase'); d.relief = { ...d.relief, kind: r.id, count: process.env.COUNT ? +process.env.COUNT : (r.count || 12), depth: r.depth || 1, side };
    const t = performance.now(); let rec: Record<string, unknown>;
    try { const s = cadSolids(d), st = cadStats(s), bytes = writeStep(s, 'x').length; rec = { id: r.id, side, dev: +lastReport.items[0].dev.toFixed(4), ctrl: st.controlPoints, faces: st.faces, stepKB: Math.round(bytes / 1024), ms: Math.round(performance.now() - t) }; }
    catch (e) { rec = { id: r.id, side, err: String(e).slice(0, 60) }; }
    fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  }
}, 900000);
