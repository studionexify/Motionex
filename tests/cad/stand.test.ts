import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { STANDS, buildStand, standSoup } from '../../src/workbench/stand';
import { applyStand } from '../../src/workbench/stand';
import { fittingOf } from '../../src/workbench/fitting';
import { buildStandCad } from '../../src/cad/standCad';

const require = createRequire(import.meta.url);
const soupVolume = (s: Float32Array) => { let v = 0; for (let t = 0; t < s.length; t += 9) v += s[t] * (s[t + 4] * s[t + 8] - s[t + 5] * s[t + 7]) - s[t + 1] * (s[t + 3] * s[t + 8] - s[t + 5] * s[t + 6]) + s[t + 2] * (s[t + 3] * s[t + 7] - s[t + 4] * s[t + 6]); return Math.abs(v / 6); };

describe('CAD stand', () => {
  it('every stand type, standard build: exact solid, STEP reads back, volume matches the faceted model', async () => {
    const K = await kernel(), occt = await require('occt-import-js')(), rows: string[] = [];
    for (const [st, build, ballast] of STANDS.filter((x) => x.id !== 'none').flatMap((x) => [[x, 'standard', false], [x, 'light', false], [x, 'heavy', true]] as const)) {
      const d = defaultDesign('shade'); d.part = 'stand'; applyStand(d.fitting!, st.id); d.fitting!.build = build; d.fitting!.ballast = ballast;
      const t = performance.now(); let msg = '';
      try {
        const r = buildStandCad(K, d)!, vol = K.measureVolume(r.solid);
        const old = soupVolume(standSoup(buildStand(d)!)), step = new Uint8Array(await (await (r.solid as any).blobSTEP()).arrayBuffer());
        const rd = occt.ReadStepFile(step, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.1 });
        msg = `${build}${ballast ? '+ballast' : ''} solids ${((r.solid as any).solids ?? []).length} vol ${vol.toFixed(0)} vs faceted ${old.toFixed(0)} (${((vol / old - 1) * 100).toFixed(1)}%) faces ${(r.solid as any).faces.length} STEP ${Math.round(step.length / 1024)} KB read ${rd.success} bodies ${rd.meshes.length}`;
        expect(rd.success).toBe(true); expect(rd.meshes.length).toBe(1); expect(Math.abs(vol / old - 1)).toBeLessThan(0.12);   // the faceted model counts overlapping prisms twice, so heavy builds read a little higher
      } catch (e) { msg = 'ERR ' + String(e).slice(0, 80); }
      rows.push(`${st.id.padEnd(10)}  ${Math.round(performance.now() - t)} ms ${msg}`);
    }
    console.log(rows.join('\n'));
    expect(rows.filter((r) => r.includes('ERR'))).toEqual([]);
    void fittingOf;
  }, 280000);
});
