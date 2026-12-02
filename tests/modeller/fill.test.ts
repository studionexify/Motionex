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
  const paint = (...regions: ReturnType<typeof newRegion>[]) => { const d = defaultDesign('vase'); d.paint = { ...defaultPaint(), regions }; d.paint.palette = ['#ece6dc', '#c8452d', '#2f6f9f']; return triangleSlots(d, cube(), ranges); };
  it('connected same colour: spreads over every connected triangle that has the seed colour, whatever the edges', () => {
    const d = defaultDesign('vase');
    const top = newRegion('face', d, 2); top.face = 'top';
    const sameTop = newRegion('fill', d, 3); sameTop.strokes = [{ r: 30, part: 'piece', p: [5, 5, 10, 0, 0, 1], same: true }];
    expect([...paint(top, sameTop)].filter((v) => v === 3).length).toBe(2);   // the two top triangles share colour 2: both become 3
    const sameSide = newRegion('fill', d, 3); sameSide.strokes = [{ r: 30, part: 'piece', p: [5, 0, 5, 0, -1, 0], same: true }];
    const s = paint(top, sameSide);
    expect([...s].filter((v) => v === 3).length).toBe(10); expect([...s].filter((v) => v === 2).length).toBe(2);   // the other ten share the body colour, across 90° edges
  });
  it('sphere brush also takes surfaces that face away; the circle brush only those facing the click', () => {
    const d = defaultDesign('vase'), mk = (s: boolean) => { const r = newRegion('brush', d, 2); r.strokes = [{ r: 8, part: 'piece', p: [5, 5, 10, 0, 0, 1], ...(s ? { s: true } : {}) }]; return [...paint(r)].filter((v) => v === 2).length; };
    expect(mk(false)).toBe(2); expect(mk(true)).toBeGreaterThan(2);
  });
});
