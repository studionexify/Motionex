// Survey of the patterns that are not in EXACT_PATTERNS: built the way the app builds them (height surface). One JSON line per pattern in OUT.
import fs from 'node:fs';
import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate, isValidShape } from '../../src/cad/coasterCad';
import { EXACT_PATTERNS } from '../../src/cad/allowed';
import { PATTERNS } from '../../src/workbench/reliefs';

it('survey2', async () => {
  const K = await kernel(), out = process.env.OUT ?? '/tmp/s2.jsonl', only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const plain = K.measureVolume(buildPlate(K, (() => { const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: 'smooth', depth: 0 }; return d; })()).solid);
  for (const p of PATTERNS) {
    if (only ? !only.includes(p.id) : EXACT_PATTERNS.has(p.id)) continue;
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: p.id, count: p.count, depth: p.depth };
    const t = Date.now(); let rec: Record<string, unknown> = { id: p.id };
    try {
      const r = buildPlate(K, d), v = K.measureVolume(r.solid), step = await (r.solid as any).blobSTEP();
      rec = { id: p.id, ok: r.report.supported, reason: r.report.reason, valid: isValidShape(K, r.solid), dv: +(v - plain).toFixed(1), stepKB: Math.round(step.size / 1024), s: Math.round((Date.now() - t) / 1000) };
    } catch (e) { rec = { id: p.id, err: String((e as Error)?.message ?? e).slice(0, 80), s: Math.round((Date.now() - t) / 1000) }; }
    fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  }
}, 20000000);
