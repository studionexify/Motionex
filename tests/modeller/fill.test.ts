// Bucket fill: spreads over joined triangles and stops at an edge sharper than its angle.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { defaultPaint, newRegion, triangleSlots } from '../../src/workbench/paint';

// a 10 mm cube whose top face is split in 2 triangles; the other 5 faces are 10 triangles
const cube = (): Float32Array => {
  const v = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const soup = new Float32Array(f.length * 9); f.forEach((t, i) => t.forEach((k, j) => soup.set(v[k], i * 9 + j * 3)));
  return soup;
};
const ranges = [{ part: 'piece', from: 0, to: 12, ox: 0, oy: 0 }];
const withFill = (angle: number) => {
  const d = defaultDesign('vase'), P = d.paint = defaultPaint(), r = newRegion('fill', d, 2);
  r.strokes!.push({ r: angle, part: 'piece', p: [5, 5, 10, 0, 0, 1] }); P.regions.push(r);   // a click on the top face
  return triangleSlots(d, cube(), ranges);
};

describe('bucket fill', () => {
  it('fills the whole face it was clicked on and nothing past the 90° edges', () => {
    const s = withFill(30);
    expect([...s].map((v, i) => (v === 2 ? i : -1)).filter((i) => i >= 0)).toEqual([2, 3]);
  });
  it('crosses edges when its angle is wide enough (a cube edge is 90°)', () => {
    expect([...withFill(95)].every((v) => v === 2)).toBe(true);
  });
  it('a click that misses every triangle facing that way fills nothing', () => {
    const d = defaultDesign('vase'), P = d.paint = defaultPaint(), r = newRegion('fill', d, 2);
    r.strokes!.push({ r: 30, part: 'nowhere', p: [5, 5, 10, 0, 0, 1] }); P.regions.push(r);
    expect([...triangleSlots(d, cube(), ranges)].every((v) => v === 1)).toBe(true);
  });
});
