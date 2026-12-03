// Layers: a hidden colour is left out (what is under it shows), a locked colour keeps its triangles.
import { describe, expect, it } from 'vitest';
import { make, meshOf, paintWith, reg } from './paintlib';
import { triangleSlots } from '../../src/workbench/paint';

describe('paint layers', () => {
  const m = meshOf(make('vase')), H = m.d.height;
  const regions = () => [reg(m.d, 'band', 2, { from: H * 0.2, to: H * 0.6 }), reg(m.d, 'band', 3, { from: H * 0.4, to: H * 0.8 })];
  const count = (s: Uint8Array, v: number) => s.filter((x) => x === v).length;
  it('later colour paints over earlier one by default', () => {
    const s = paintWith(m, regions()); expect(count(s, 2)).toBeGreaterThan(0); expect(count(s, 3)).toBeGreaterThan(count(s, 2) * 0.9);
  });
  it('hiding colour 3 shows colour 2 under it, and colour 3 is gone', () => {
    const all = paintWith(m, regions()); m.d.paint!.hidden = [3];
    const s = triangleSlots(m.d, m.soup, m.ranges);
    expect(count(s, 3)).toBe(0); expect(count(s, 2)).toBeGreaterThan(count(all, 2));
  });
  it('locking colour 2 keeps the overlap colour 2', () => {
    const all = paintWith(m, regions()); m.d.paint!.locked = [2];
    const s = triangleSlots(m.d, m.soup, m.ranges);
    expect(count(s, 2)).toBeGreaterThan(count(all, 2)); expect(count(s, 2) + count(s, 3)).toBe(count(all, 2) + count(all, 3));
  });
});
