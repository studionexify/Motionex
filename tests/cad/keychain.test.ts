// Keychains as exact CAD: every plate shape builds a valid solid whose volume matches the preview mesh; text artwork is raised,
// engraved or cut through from the glyphs' own curves; a border and a tab are fused, the ring hole cut.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { kernel } from './kernel';
import { defaultDesign } from '../../src/workbench/design';
import { keychainMesh } from '../../src/workbench/keychain';
import { KEY_SHAPES } from '../../src/workbench/keyshapes';
import { buildKeychain } from '../../src/cad/keychainCad';
import { isValidShape } from '../../src/cad/coasterCad';
import { textToKeyVec } from '../../src/workbench/relief-import';
import { bytesToMap } from '../../src/workbench/reliefs';

(globalThis as any).__nodeFs = fs;
const meshVol = (m: { pos: number[]; idx: number[] }) => { let v = 0; const P = m.pos; for (let i = 0; i < m.idx.length; i += 3) { const a = m.idx[i] * 3, b = m.idx[i + 1] * 3, c = m.idx[i + 2] * 3; v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6; } return Math.abs(v); };

describe('keychain CAD', () => {
  it('every plate shape: valid solid, volume matches the preview', async () => {
    const K = await kernel(), bad: string[] = [];
    for (const sh of KEY_SHAPES) for (const v of [{}, { round: 1 }, { border: 1.2 }, { border: 1.2, round: 1, shapeRot: 20 }]) {
      const d = defaultDesign('keychain'); Object.assign(d.keychain!, { backing: sh.id }, v);
      let r: ReturnType<typeof buildKeychain>; try { r = buildKeychain(K, d); } catch (e) { bad.push(`${sh.id} ${JSON.stringify(v)}: threw ${String((e as Error)?.message ?? e).slice(0, 80)}`); continue; }
      const { solid, report } = r;
      const cad = K.measureVolume(solid), mesh = meshVol(keychainMesh(d, 0.25)), err = Math.abs(cad - mesh) / mesh;
      if (!report.supported || !isValidShape(K, solid) || err > 0.02) bad.push(`${sh.id} ${JSON.stringify(v)}: ${report.reason ?? ''} valid ${isValidShape(K, solid)} cad ${cad.toFixed(0)} mesh ${mesh.toFixed(0)}`);
    }
    expect(bad).toEqual([]);
  }, 600000);
  it('text artwork: raised, engraved, cut through, with a border and a STEP file', async () => {
    const K = await kernel();
    const vec = textToKeyVec('Ab8', 'system-ui, sans-serif')!;
    expect(vec.loops.length).toBeGreaterThan(3);
    const map = bytesToMap(Math.round(64 * vec.aspect), 64, new Uint8Array(Math.round(64 * vec.aspect) * 64)), vols: Record<string, number> = {};
    for (const mode of ['raised', 'engraved', 'cut'] as const) {
      const d = defaultDesign('keychain'); Object.assign(d.keychain!, { backing: 'rect', vec, mode, border: 1, map });
      const { solid, report } = buildKeychain(K, d);
      expect(report.supported, report.reason).toBe(true);
      expect(isValidShape(K, solid)).toBe(true);
      vols[mode] = K.measureVolume(solid);
      const step = await (solid as any).blobSTEP(); expect(step.size).toBeGreaterThan(1000);
    }
    const d = defaultDesign('keychain'); Object.assign(d.keychain!, { backing: 'rect', border: 1, map, vec, relief: 0 }); const plain = K.measureVolume(buildKeychain(K, d).solid);
    expect(vols.raised).toBeGreaterThan(plain + 10);
    expect(vols.engraved).toBeLessThan(plain - 10);
    expect(vols.cut).toBeLessThan(vols.engraved);
  }, 300000);
});
