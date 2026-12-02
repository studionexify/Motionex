// Survey: which patterns build as valid, light, reasonably fast CAD on a coaster. Results go to /tmp/survey.jsonl (one line per pattern).
import fs from 'node:fs';
import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate, isValidShape } from '../../src/cad/coasterCad';
import { PATTERNS } from '../../src/workbench/reliefs';
import { patternGeo } from '../../src/workbench/patterngeo';

const BASIC = ['ribbed', 'grooves', 'fins', 'rings', 'wavy', 'guilloche', 'vwaves', 'bubbles', 'bumps', 'pyramid', 'diamond', 'hammered', 'sand'];
it('survey', async () => {
  const K = await kernel(), out = process.env.OUT ?? '/tmp/survey.jsonl';
  const ids = [...PATTERNS.map((p) => p.id), ...BASIC];
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const id of ids) {
    if (only && !only.includes(id)) continue;
    let hybrid = false; try { const g = patternGeo(id, 1, 'x'); hybrid = !!g?.hybrid; } catch { /* basic */ }
    if (hybrid) { fs.appendFileSync(out, JSON.stringify({ id, status: 'hybrid-removed' }) + '\n'); continue; }
    const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: id, count: 6, depth: 1 };
    const t = performance.now(); let rec: Record<string, unknown> = { id };
    try {
      const { solid, report } = buildPlate(K, d);
      const ms = Math.round(performance.now() - t);
      if (!report.supported) rec = { id, status: 'unsupported', reason: report.reason, ms };
      else { const step = await (solid as any).blobSTEP(); const plain = K.measureVolume(buildPlate(K, { ...d, relief: { ...d.relief, kind: 'smooth', depth: 0 } } as typeof d).solid), v = K.measureVolume(solid); rec = { id, status: !isValidShape(K, solid) ? 'invalid' : Math.abs(v - plain) < plain * 0.002 ? 'no-effect' : 'ok', ms, faces: (solid as any).faces.length, stepKB: Math.round(step.size / 1024), vol: Math.round(K.measureVolume(solid)) }; }
    } catch (e) { rec = { id, status: 'error', err: String(e).slice(0, 60), ms: Math.round(performance.now() - t) }; }
    fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  }
}, 7200000);
