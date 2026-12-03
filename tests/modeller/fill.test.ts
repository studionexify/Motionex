// Bucket fill: spreads over joined triangles and stops at an edge sharper than its angle.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { defaultPaint, newRegion, triangleSlots } from '../../src/workbench/paint';
import { exportSolids } from '../../src/workbench/meshbuild';

// a 10 mm cube whose top face is split in 2 triangles; the other 5 faces are 10 triangles
const cube = (): Float32Array => {
  const v = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const soup = new Float32Array(f.length * 9); f.forEach((t, i) => t.forEach((k, j) => soup.set(v[k], i * 9 + j * 3)));
  return soup;
};
const ranges = [{ part: 'piece', from: 0, to: 12, ox: 0, oy: 0 }];
const withFill = (angle: number) => {
  const d = defaultDesign('coaster'), P = d.paint = defaultPaint(), r = newRegion('fill', d, 2);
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
  const paint = (...regions: ReturnType<typeof newRegion>[]) => { const d = defaultDesign('coaster');   // a flat block: faces are told apart by their tilt, as on a coaster
     d.paint = { ...defaultPaint(), regions }; d.paint.palette = ['#ece6dc', '#c8452d', '#2f6f9f']; return triangleSlots(d, cube(), ranges); };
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

  // a 20 × 20 mm floor in 1 mm cells with a raised block of w × w cells in the middle (steep sides: a fill stops at them)
  const blockPlate = (w: number) => {
    const tri: number[][][] = [], lo = 10 - Math.floor(w / 2), hi = lo + w, quad = (a: number[], b: number[], c: number[], e: number[]) => { tri.push([a, b, c], [a, c, e]); };
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) if (!(i >= lo && i < hi && j >= lo && j < hi)) quad([i, j, 0], [i + 1, j, 0], [i + 1, j + 1, 0], [i, j + 1, 0]);
    const z = 1.5;   // top and four sides of the block
    quad([lo, lo, z], [hi, lo, z], [hi, hi, z], [lo, hi, z]);
    quad([lo, lo, 0], [hi, lo, 0], [hi, lo, z], [lo, lo, z]); quad([hi, lo, 0], [hi, hi, 0], [hi, hi, z], [hi, lo, z]);
    quad([hi, hi, 0], [lo, hi, 0], [lo, hi, z], [hi, hi, z]); quad([lo, hi, 0], [lo, lo, 0], [lo, lo, z], [lo, hi, z]);
    const soup = new Float32Array(tri.length * 9); tri.forEach((t, i) => t.forEach((v, k) => soup.set(v, i * 9 + k * 3)));
    return soup;
  };
  const fillFrom = (soup: Float32Array) => { const d = defaultDesign('coaster'), r = newRegion('fill', d, 2); r.strokes = [{ r: 30, part: 'piece', p: [0.5, 0.5, 0, 0, 0, 1] }]; d.paint = { ...defaultPaint(), regions: [r] };
    return triangleSlots(d, soup, [{ part: 'piece', from: 0, to: soup.length / 9, ox: 0, oy: 0 }]); };
  it('a fill takes the small island boxed in by steep edges, but not a big one', () => {
    expect([...fillFrom(blockPlate(1))].every((v) => v === 2)).toBe(true);   // 1 + 4 mm² of block: a hole
    expect([...fillFrom(blockPlate(4))].some((v) => v === 1)).toBe(true);    // 16 + 24 mm² of block: left alone
  });
  it('a dab smaller than the triangle under it still colours that triangle', () => {
    const d = defaultDesign('coaster'), soup = blockPlate(1), r = newRegion('brush', d, 2); r.strokes = [{ r: 0.05, part: 'piece', p: [5.5, 5.5, 0, 0, 0, 1] }]; d.paint = { ...defaultPaint(), regions: [r] };
    const s = triangleSlots(d, soup, [{ part: 'piece', from: 0, to: soup.length / 9, ox: 0, oy: 0 }]);
    expect([...s].filter((v) => v === 2).length).toBe(1);
  });
  // a real vase wall: the quick mesh of the default design
  const vase = () => { const d = defaultDesign('vase'), soup = exportSolids(d, 'all', 'quick')[0].soup, n = soup.length / 9, rg = [{ part: 'piece', from: 0, to: n, ox: 0, oy: 0 }];
    let best = 0, bd = 1e9; const cen = (t: number) => [0, 1, 2].map((a) => (soup[t * 9 + a] + soup[t * 9 + 3 + a] + soup[t * 9 + 6 + a]) / 3);
    for (let t = 0; t < n; t++) { const [x, y, z] = cen(t), dd = Math.hypot(y, z - 50) + (x > 0 ? 0 : 1e6); if (dd < bd) { bd = dd; best = t; } }
    const [x, y, z] = cen(best); return { d, soup, n, rg, cen, seed: [x, y, z, 1, 0, 0] as number[] }; };
  const stroke = (v: ReturnType<typeof vase>, extra: object) => { const r = newRegion('brush', v.d, 2); r.strokes = [{ r: 3, part: 'piece', p: v.seed, ...extra }]; v.d.paint = { ...defaultPaint(), regions: [r] }; return triangleSlots(v.d, v.soup, v.rg); };
  it('vertical brush: a stripe the full height, only on the clicked side', () => {
    const v = vase(), s = stroke(v, { v: 'col' }), zs: number[] = [];
    for (let t = 0; t < v.n; t++) if (s[t] === 2) { const [x, y, z] = v.cen(t); zs.push(z); expect(x).toBeGreaterThan(0); expect(Math.abs(y)).toBeLessThan(6); }
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(v.d.height * 0.85);
  });
  it('horizontal brush: a band all the way round at the click height, only on the clicked side of the wall', () => {
    const v = vase(), s = stroke(v, { v: 'ring' }), ang: number[] = [];
    for (let t = 0; t < v.n; t++) if (s[t] === 2) { const [x, y, z] = v.cen(t); expect(Math.abs(z - 50)).toBeLessThan(6); ang.push(Math.atan2(y, x)); }
    expect(Math.max(...ang) - Math.min(...ang)).toBeGreaterThan(5.5);   // nearly a full turn (radians)
    expect(ang.length).toBeLessThan(v.n * 0.2);
  });
  it('gap fill: a small dab disappears into the colour around it, a big patch stays', () => {
    const v = vase(); expect([...stroke(v, {})].some((x) => x === 2)).toBe(true);
    v.d.paint!.gapArea = 400; expect([...triangleSlots(v.d, v.soup, v.rg)].some((x) => x === 2)).toBe(false);   // a 3 mm dab is ~30 mm²
    v.d.paint!.gapArea = 1; expect([...triangleSlots(v.d, v.soup, v.rg)].some((x) => x === 2)).toBe(true);
  });
});
