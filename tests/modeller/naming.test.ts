// Export file names say what the piece is and are unique per design.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { defaultPaint, newRegion } from '../../src/workbench/paint';
import { exportName } from '../../src/workbench/naming';

describe('export names', () => {
  it('describe the piece', () => {
    const d = defaultDesign('vase'); d.relief = { ...d.relief, kind: 'ribbed', count: 60, depth: 1.2 }; d.section = 'flower'; d.sides = 6; d.twist = 45;
    const n = exportName(d);
    expect(n).toMatch(/^vase-vase-flower6-twist45-ribbed-60x1p2-140x185mm-/);
    expect(n).toMatch(/-[a-z0-9]{5}$/);
    expect(n).not.toMatch(/[^a-z0-9-]/);
  });
  it('coasters name the shape, count, pattern, mode and scope', () => {
    const d = defaultDesign('coaster'); d.coaster!.count = 4; d.coaster!.caseOn = true;
    expect(exportName(d)).toMatch(/^coasters-4x-.*-hexcells-8x1-deboss-.*-case-/);
    expect(exportName(d, 'plate')).toContain('-only-plate-');
  });
  it('differ whenever the design differs, repeat when it does not', () => {
    const names = new Set<string>(); const base = defaultDesign('vase');
    for (const edit of [(d: any) => { d.height += 1; }, (d: any) => { d.twist = 30; }, (d: any) => { d.relief.depth = 2; }, (d: any) => { d.smoothing = 0.5; }, (d: any) => { d.profile[1].r += 0.01; }, (d: any) => {}]) { const d = structuredClone(base); edit(d); names.add(exportName(d)); }
    expect(names.size).toBe(6);
    const a = structuredClone(base), b = structuredClone(base); a.name = 'x'; b.name = 'x';
    expect(exportName(a)).toBe(exportName(b));
    expect(exportName(a)).toMatch(/^x-/);
  });
  it('mention colours when painted, and tell different paint apart', () => {
    const a = defaultDesign('vase'), b = structuredClone(a); a.paint = defaultPaint(); b.paint = defaultPaint();
    const r1 = newRegion('band', a, 2), r2 = newRegion('band', b, 3); r2.from = 10;
    a.paint.regions = [r1]; b.paint.regions = [r2];
    expect(exportName(a)).toContain('2colour'); expect(exportName(b)).toContain('3colour');
    expect(exportName(a)).not.toBe(exportName(b));
  });
});
