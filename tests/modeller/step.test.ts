// CAD output of the Modeller: the STEP file is a B-rep (no triangles), OpenCascade reads it back as closed solids
// whose size and volume match the design, and it agrees with the mesh export of the same design.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { defaultDesign, type Design, type Family } from '../../src/workbench/design';
import { cadSolids, lastReport } from '../../src/workbench/cadbuild';
import { exportSolids } from '../../src/workbench/meshbuild';
import { cadStats, writeStep } from '../../src/io/step';
import { edgeReport, weld } from '../../src/io/modelexport';

const require = createRequire(import.meta.url);
interface OMesh { name?: string; attributes: { position: { array: number[] } }; index: { array: number[] }; brep_faces?: unknown[] }
let occt: { ReadStepFile(b: Uint8Array, p: object | null): { success: boolean; meshes: OMesh[] } } | null = null;
async function read(bytes: Uint8Array, defl = 0.0005) {
  occt ??= await require('occt-import-js')();
  return occt!.ReadStepFile(bytes, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: defl, angularDeflection: 0.05 });
}
const volume = (pos: ArrayLike<number>, idx: ArrayLike<number>) => {
  let s = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    s += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return s / 6;
};
const soupVolume = (soup: Float32Array) => { const idx = new Uint32Array(soup.length / 3).map((_, i) => i); return volume(soup, idx); };

async function check(d: Design, label: string, defl = 0.0005) {
  const solids = cadSolids(d);
  const bytes = writeStep(solids, 'piece'), st = cadStats(solids);
  const r = await read(bytes, defl);
  expect(r.success, `${label} reads`).toBe(true);
  const names = r.meshes.map((m) => m.name);
  expect(r.meshes.length, `${label} bodies ${names}`).toBe(solids.length);
  let vol = 0, minZ = Infinity, maxZ = -Infinity, maxR = 0;
  for (const m of r.meshes) {
    const p = m.attributes.position.array, ix = m.index.array;
    const w = weld(Float32Array.from(ix, (i) => p[i * 3]).length ? Float32Array.from({ length: ix.length * 3 }, (_, k) => p[ix[Math.floor(k / 3)] * 3 + (k % 3)]) : new Float32Array());
    const e = edgeReport(w); expect(e.open, `${label} ${m.name} open edges`).toBe(0);
    vol += Math.abs(volume(p, ix));
    for (let k = 0; k < p.length; k += 3) { minZ = Math.min(minZ, p[k + 2]); maxZ = Math.max(maxZ, p[k + 2]); maxR = Math.max(maxR, Math.hypot(p[k], p[k + 1])); }
  }
  return { st, vol, minZ, maxZ, maxR, bytes: bytes.length, report: lastReport.items.map((x) => ({ ...x })) };
}

describe('modeller STEP (CAD)', () => {
  for (const fam of ['vase', 'bowl'] as Family[]) {
    it(`${fam}: NURBS B-rep reads back as closed solids matching the mesh`, async () => {
      const d = defaultDesign(fam);
      const c = await check(d, fam);
      console.log(fam, JSON.stringify({ ...c.st, kb: Math.round(c.bytes / 1024), dev: c.report }));
      expect(c.st.nurbs).toBeGreaterThan(0);
      expect(Math.abs(c.minZ)).toBeLessThan(0.05); expect(Math.abs(c.maxZ - d.height)).toBeLessThan(0.05);
      const ms = exportSolids(d); let mR = 0; for (const s of ms) for (let k = 0; k < s.soup.length; k += 3) mR = Math.max(mR, Math.hypot(s.soup[k], s.soup[k + 1]));
      expect(Math.abs(c.maxR - mR)).toBeLessThan(0.1);
      const meshVol = ms.reduce((a, s) => a + Math.abs(soupVolume(s.soup)), 0);
      expect(c.vol / meshVol).toBeGreaterThan(0.98); expect(c.vol / meshVol).toBeLessThan(1.02);
    }, 180_000);
  }

  // [label, edit, volume tolerance, read-back mesh deflection (bbox ratio)]. Bubbles are a very dense relief: its surfaces carry
  // ~160k control points each and the read-back mesher cannot close such faces at the fine default deflection (the solid itself
  // is closed: 0 open edges at 0.003), so that one is read back more coarsely.
  const variants: [string, (d: Design) => void, number, number?][] = [
    ['faceted twisted', (d) => { d.section = 'faceted'; d.sides = 6; d.twist = 90; }, 0.02],
    ['star', (d) => { d.section = 'star'; d.sides = 7; }, 0.02],
    ['teeth', (d) => { d.section = 'teeth'; d.sides = 12; }, 0.02],
    ['flower narrow top', (d) => { d.section = 'flower'; d.sides = 6; d.narrowTop = 0.3; }, 0.02],
    ['squircle', (d) => { d.section = 'square'; d.depth = 0.4; }, 0.02],
    ['wall profile thick base', (d) => { d.wallProfile = [{ t: 0, w: d.wall * 2.5 }, { t: 0.4, w: d.wall }, { t: 1, w: d.wall * 0.8 }]; d.floorThickness = 4; }, 0.02],
    ['wall profile on a ribbed twisted star', (d) => { d.section = 'star'; d.sides = 7; d.twist = 60; d.relief = { ...d.relief, kind: 'ribbed', count: 28, depth: 1.2 }; d.wallProfile = [{ t: 0, w: 3 }, { t: 0.6, w: 1.6 }, { t: 1, w: 2.4 }]; }, 0.05],
    ['ribbed', (d) => { d.relief = { ...d.relief, kind: 'ribbed', count: 40, depth: 1.5 }; }, 0.05],
    ['wavy inside+outside', (d) => { d.relief = { ...d.relief, kind: 'wavy', count: 12, depth: 3, side: 'both' }; }, 0.05],
    ['bubbles', (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 18, depth: 2.5 }; }, 0.05, 0.003],
  ];
  for (const [label, edit, tolVol, defl] of variants) {
    it(`vase ${label}`, async () => {
      const d = defaultDesign('vase'); edit(d);
      const c = await check(d, label, defl);
      const meshVol = exportSolids(d).reduce((a, s) => a + Math.abs(soupVolume(s.soup)), 0);
      console.log(label, JSON.stringify({ ...c.st, kb: Math.round(c.bytes / 1024), vol: +(c.vol / meshVol).toFixed(4), dev: c.report.map((r) => +r.dev.toFixed(4)) }));
      expect(Math.abs(c.vol / meshVol - 1)).toBeLessThan(tolVol);
    }, 240_000);
  }
});
