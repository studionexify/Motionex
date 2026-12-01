// Pilot: build sharp patterns as the fitted height surface; report time, STEP size, validity, volume change and overshoot.
import { it } from 'vitest';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { buildPlate, isValidShape } from '../../src/cad/coasterCad';
import { PATTERNS } from '../../src/workbench/reliefs';

(globalThis as any).__cadLog = (m: string) => { if (process.env.LAPS) console.log('LOG', m); };
it('pilot', async () => {
  const K = await kernel(), ids = (process.env.IDS ?? 'seigaiha').split(','), mode = (process.env.PMODE ?? 'emboss') as 'emboss' | 'deboss';
  const plain = (() => { const d = defaultDesign('coaster'); d.relief = { ...d.relief, kind: 'smooth', depth: 0 }; return K.measureVolume(buildPlate(K, d).solid); })();
  for (const id of ids) {
    const p = PATTERNS.find((x) => x.id === id)!, d = defaultDesign('coaster'); d.coaster!.mode = mode; d.relief = { ...d.relief, kind: id, count: p.count, depth: p.depth };
    const t = Date.now(); let out: Record<string, unknown> = { id, mode };
    try {
      const r = buildPlate(K, d, (process.env.FORCE ?? 'surface') as 'surface' | 'exact'), v = K.measureVolume(r.solid), step = await (r.solid as any).blobSTEP();
      out = { ...out, ok: r.report.supported, valid: isValidShape(K, r.solid), dv: +(v - plain).toFixed(1), stepKB: Math.round(step.size / 1024), s: Math.round((Date.now() - t) / 1000) };
    } catch (e) { out = { ...out, err: String((e as Error)?.message ?? e).slice(0, 80), s: Math.round((Date.now() - t) / 1000) }; }
    console.log('PILOT', JSON.stringify(out));
  }
}, 3000000);
