// Painted pieces: slots per triangle, and the Bambu-layout 3MF reads back with the same colours.
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { defaultDesign } from '../../src/workbench/design';
import { exportSolids } from '../../src/workbench/meshbuild';
import { defaultPaint, newRegion, slotsUsed } from '../../src/workbench/paint';
import { paintCode, writeModel } from '../../src/io/modelexport';
import { parse3MF, paintState } from '../../src/io/threemf';

const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const count = (a: ArrayLike<number>, v: number) => { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] === v) c++; return c; };

describe('paint codes', () => {
  it('round-trip through the reader', () => { for (let e = 1; e <= 16; e++) expect(paintState(paintCode(e)) || 1).toBe(e); });
});

describe('painted vase', () => {
  const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: 'ribbed', count: 24, depth: 1.5 };
  d.paint = defaultPaint();
  const band = newRegion('band', d, 2); band.from = 0; band.to = 40;
  const inner = newRegion('face', d, 3); inner.face = 'inner';
  const rib = newRegion('relief', d, 4); rib.relief = 'raised';
  d.paint.regions = [band, inner, rib];

  it('slots land where the regions are', () => {
    const [s] = exportSolids(d, 'all', 'quick');
    expect(s.slots!.length).toBe(s.soup.length / 9);
    for (const slot of [1, 2, 3, 4]) expect(count(s.slots!, slot), `slot ${slot}`).toBeGreaterThan(50);
    // band triangles are low, inside-wall triangles face the axis
    for (let t = 0; t < s.slots!.length; t += 97) {
      const z = (s.soup[t * 9 + 2] + s.soup[t * 9 + 5] + s.soup[t * 9 + 8]) / 3;
      if (s.slots![t] === 2) expect(z).toBeLessThanOrEqual(40.5);
    }
    expect(slotsUsed(d)).toBe(4);
  }, 60_000);

  it('3MF carries filaments, paint_color and Bambu project files', async () => {
    const solids = exportSolids(d, 'all', 'quick');
    const f = await writeModel(solids, '3mf', 'vase', { palette: d.paint!.palette });
    const zip = await JSZip.loadAsync(f.data);
    for (const n of ['3D/3dmodel.model', '3D/Objects/object_1.model', '3D/_rels/3dmodel.model.rels', 'Metadata/model_settings.config', 'Metadata/project_settings.config']) expect(zip.file(n), n).toBeTruthy();
    const root = await zip.file('3D/3dmodel.model')!.async('string');
    expect(root).toContain('BambuStudio-'); expect(root).toContain('BambuStudio:3mfVersion');
    const proj = JSON.parse(await zip.file('Metadata/project_settings.config')!.async('string'));
    expect(proj.filament_colour).toEqual(d.paint!.palette.map((c) => c.toUpperCase()));
    const r = await parse3MF(ab(f.data));
    expect(r.filamentColors).toEqual(proj.filament_colour);
    expect(r.objects).toHaveLength(1);
    const o = r.objects[0], want = solids[0].slots!;
    // welding only drops zero-area triangles: per-slot counts match to within that
    for (const slot of [1, 2, 3, 4]) {
      const got = count(o.color!, slot) + (slot === 1 ? count(o.color!, 0) : 0);
      expect(Math.abs(got - count(want, slot)) / count(want, slot)).toBeLessThan(0.01);
    }
  }, 60_000);

  it('unpainted 3MF stays a plain single model', async () => {
    const e = defaultDesign('bowl'); const f = await writeModel(exportSolids(e, 'all', 'quick'), '3mf', 'b', undefined);
    const zip = await JSZip.loadAsync(f.data); expect(zip.file('Metadata/project_settings.config')).toBeNull();
  }, 60_000);
});

describe('painted coaster set', () => {
  it('colours plates and case as parts, relief by height', async () => {
    const d = defaultDesign('coaster'); d.coaster!.count = 2; d.coaster!.caseOn = true; d.coaster!.mode = 'emboss';
    d.paint = defaultPaint();
    const caseR = newRegion('part', d, 2); caseR.part = 'case';
    const p2 = newRegion('part', d, 3); p2.part = 'plate-2';
    const rel = newRegion('relief', d, 4); rel.relief = 'raised'; rel.slot = 4;
    d.paint.regions = [caseR, p2, rel];
    const solids = exportSolids(d, 'all', 'export');
    expect(solids.map((s) => s.part)).toEqual(['case-floor', 'case-wall', 'plate-1', 'plate-2']);
    expect(solids[0].slots!.every((v) => v === 2)).toBe(true);
    expect(solids[1].slots!.every((v) => v === 2)).toBe(true);
    expect(count(solids[2].slots!, 4)).toBeGreaterThan(20);            // raised pattern on plate 1
    expect(count(solids[3].slots!, 3)).toBeGreaterThan(20);            // plate 2 body in colour 3
    const r = await parse3MF(ab((await writeModel(solids, '3mf', 'set', { palette: d.paint.palette })).data));
    expect(r.objects).toHaveLength(4);
  }, 120_000);
});
