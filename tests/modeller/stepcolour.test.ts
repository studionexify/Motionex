// STEP colours: whole faces and whole parts carry their paint colour (AP214 styled items), read back through OpenCascade.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { cadSolids } from '../../src/workbench/cadbuild';
import { cadStepBytes } from '../../src/cad/builtCad';
import { writeStep } from '../../src/io/step';
import { defaultPaint, newRegion, stepPaint } from '../../src/workbench/paint';
import { kernel } from '../cad/kernel';

const require = createRequire(import.meta.url);
interface OMesh { name?: string; color?: number[]; brep_faces?: { first: number; last: number; color: number[] | null }[] }
const read = async (bytes: Uint8Array) => (await require('occt-import-js')()).ReadStepFile(bytes, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.01, angularDeflection: 0.2 }) as { success: boolean; meshes: OMesh[] };
// OpenCascade hands colours back in linear light; the file holds the sRGB values
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const near = (c: number[] | null | undefined, hex: string) => !!c && [0, 2, 4].every((i, k) => Math.abs(c[k] - lin(parseInt(hex.slice(1 + i, 3 + i), 16) / 255)) < 0.01);

describe('STEP colours', () => {
  it('vase: a face region colours the outer wall faces, the rest keep the body colour', async () => {
    const d = defaultDesign('vase'), P = d.paint = defaultPaint(); P.palette = ['#ece6dc', '#c8452d', '#2f6f9f'];
    const outer = newRegion('face', d, 2); outer.face = 'outer'; const rim = newRegion('face', d, 3); rim.face = 'top'; const band = newRegion('band', d, 3); P.regions.push(outer, rim, band);
    const sp = stepPaint(d)!; expect(sp.skipped).toBe(1);   // the band cuts across faces: mesh formats only
    const r = await read(writeStep(cadSolids(d), 'p', sp)); expect(r.success).toBe(true);
    const colours = r.meshes.flatMap((m) => (m.brep_faces ?? []).map((f) => f.color)).concat(r.meshes.map((m) => m.color ?? null));
    expect(colours.some((c) => near(c, '#c8452d'))).toBe(true);   // outer wall
    expect(colours.some((c) => near(c, '#2f6f9f'))).toBe(true);   // rim and floor
    expect(colours.some((c) => near(c, '#ece6dc'))).toBe(true);   // inner wall and base keep the body colour
  }, 120_000);
  it('vase without paint: no styled items', () => {
    expect(new TextDecoder().decode(writeStep(cadSolids(defaultDesign('vase')), 'p'))).not.toContain('STYLED_ITEM');
  }, 60_000);
  it('coaster set: the case and the plates take their own colour', async () => {
    const d = defaultDesign('coaster'); d.coaster!.count = 2; d.coaster!.caseOn = true;
    const P = d.paint = defaultPaint(); P.palette = ['#ece6dc', '#c8452d']; const c = newRegion('part', d, 2); c.part = 'case'; P.regions.push(c);
    const K = await kernel(); const r = await read(await cadStepBytes(K, d, 'all')); expect(r.success).toBe(true);
    const named = r.meshes.map((m) => ({ name: m.name ?? '', color: m.color ?? m.brep_faces?.[0]?.color }));
    expect(named.some((m) => /case/i.test(m.name) && near(m.color, '#c8452d'))).toBe(true);
    expect(named.some((m) => /plate/i.test(m.name) && !near(m.color, '#c8452d'))).toBe(true);
  }, 180_000);
});
