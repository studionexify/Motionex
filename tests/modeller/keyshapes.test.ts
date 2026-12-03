// Every keychain plate shape builds a closed solid, at its default and its extreme parameters, rotated and rounded.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { keychainMesh, keychainSize } from '../../src/workbench/keychain';
import { KEY_SHAPES, shapeOutline } from '../../src/workbench/keyshapes';
import { edgeReport, weld } from '../../src/io/modelexport';

const soupOf = (m: { pos: number[]; idx: number[] }) => { const s = new Float32Array(m.idx.length * 3); m.idx.forEach((v, i) => { s[i * 3] = m.pos[v * 3]; s[i * 3 + 1] = m.pos[v * 3 + 1]; s[i * 3 + 2] = m.pos[v * 3 + 2]; }); return s; };

describe('keychain shapes', () => {
  for (const sh of KEY_SHAPES) it(`${sh.cat} · ${sh.name}`, () => {
    const variants = [{}, { shapeRot: 30, round: 1.5, border: 1.2 }, ...(sh.n ? [{ shapeN: sh.n[1] }, { shapeN: sh.n[2] }] : []), ...(sh.r ? [{ shapeR: sh.r[1] }, { shapeR: sh.r[2] }] : [])];
    for (const v of variants) {
      const d = defaultDesign('keychain'); Object.assign(d.keychain!, { backing: sh.id, holeKind: 'tab' }, v);
      const s = soupOf(keychainMesh(d, 0.6));
      expect(s.length / 9, JSON.stringify(v)).toBeGreaterThan(20);
      expect(edgeReport(weld(s)).open, JSON.stringify(v)).toBe(0);
      const z = keychainSize(d.keychain!); expect(z.w).toBeGreaterThan(20); expect(z.h).toBeGreaterThan(10);
    }
    const o = shapeOutline(sh.id);
    if (o) { expect(Math.min(...o)).toBeCloseTo(-1, 6); expect(Math.max(...o)).toBeCloseTo(1, 6); }
  });
});

describe('keychain surface patterns', () => {
  for (const kind of ['honeycomb', 'brick', 'polka', 'wavy', 'hexcells']) for (const patMode of ['raised', 'carved'] as const) it(`${kind} · ${patMode}`, () => {
    const d = defaultDesign('keychain'); Object.assign(d.keychain!, { backing: 'heart', patMode, border: 1 });
    d.relief = { ...d.relief, kind, count: 6, depth: 0.8 };
    const s = soupOf(keychainMesh(d, 0.5));
    expect(edgeReport(weld(s)).open).toBe(0);
    let lo = Infinity, hi = -Infinity; for (let k = 2; k < s.length; k += 3) { lo = Math.min(lo, s[k]); hi = Math.max(hi, s[k]); }
    expect(lo).toBeCloseTo(0, 4);
    if (patMode === 'raised') expect(hi).toBeGreaterThan(2.3); else expect(hi).toBeCloseTo(2.6, 3);   // border 0.6 on a 2 mm plate
    expect(keychainSize(d.keychain!, d.relief).t).toBeCloseTo(patMode === 'raised' ? 2.8 : 2.6, 6);
  });
});
