// Painting is controlled: a stroke, fill or region colours the side the user meant and nothing else.
// Ground truth comes from stepping off each triangle along its normal (tests/modeller/paintlib.ts), not from the paint code.
import { describe, expect, it } from 'vitest';
import { make, meshOf, clickOn, paintWith, brush, fill, reg, tally, type Side } from './paintlib';
import { sideOfHit } from '../../src/workbench/paint';

const designs: [string, () => ReturnType<typeof make>][] = [
  ['vase', () => make('vase')], ['bowl', () => make('bowl')], ['pendant', () => make('pendant')], ['shade', () => make('shade')],
  ['vase, star section + twist + diamond relief', () => make('vase', (d) => { d.twist = 120; d.section = 'star'; d.relief = { ...d.relief, kind: 'diamond', count: 20, depth: 2 }; })],
  ['bowl, bubbles on both walls', () => make('bowl', (d) => { d.relief = { ...d.relief, kind: 'bubbles', count: 16, depth: 1.2, side: 'both' }; })],
];
const area = (t: ReturnType<typeof tally>, ...sides: Side[]) => sides.reduce((a, s) => a + (t.per[s]?.area ?? 0), 0);

describe('paint isolation on vase, bowl, pendant and shade', () => {
  for (const [name, mk] of designs) {
    describe(name, () => {
      const d = mk(), m = meshOf(d), H = d.height;
      for (const [side, other] of [['outer', 'inner'], ['inner', 'outer']] as const) {
        const p = clickOn(m, side, H * 0.5, 0);
        it(`a click on the ${side} wall: circle, sphere and fine point stay on it, inside their radius`, () => {
          expect(sideOfHit(d, p, p.slice(3))).toBe(side);
          for (const [tag, r, s] of [['circle', 6, false], ['sphere', 6, true], ['point', 1.5, false]] as const) {
            const t = tally(m, paintWith(m, [brush(d, 2, { r, p, ...(s ? { s: true } : {}) })]), 2, p);
            expect(area(t, side), `${tag} paints something`).toBeGreaterThan(0);
            expect(area(t, other), `${tag} reaches the ${other} wall`).toBe(0);
            expect(t.far, `${tag} radius`).toBeLessThanOrEqual(r + 1e-3);
          }
        });
        it(`vertical and horizontal strokes on the ${side} wall never reach the ${other} wall`, () => {
          for (const v of ['col', 'ring'] as const) {
            const t = tally(m, paintWith(m, [brush(d, 2, { r: 3, p, v })]));
            expect(area(t, side), v).toBeGreaterThan(0); expect(area(t, other), v).toBe(0);
            if (v === 'ring') expect(t.zhi - t.zlo, 'ring stays at the click height').toBeLessThanOrEqual(2 * 3 + 6);
          }
        });
        it(`a fill on the ${side} wall never crosses to the ${other} wall`, () => {
          for (const a of [20, 45, 80]) { const t = tally(m, paintWith(m, [fill(d, 2, a, p)])); expect(area(t, side)).toBeGreaterThan(0); expect(area(t, other), `edge angle ${a}`).toBe(0); }
        });
        it(`the height range tool colours only the ${side} side of the band`, () => {
          const only = sideOfHit(d, p, p.slice(3)), t = tally(m, paintWith(m, [reg(d, 'band', 2, { from: H * 0.45, to: H * 0.55, only })]));
          expect(area(t, side)).toBeGreaterThan(0); expect(area(t, other, 'rim', 'under')).toBe(0);
          expect(t.zlo).toBeGreaterThanOrEqual(H * 0.45 - 1); expect(t.zhi).toBeLessThanOrEqual(H * 0.55 + 1);
        });
      }
      it('face regions colour exactly that surface: outside, inside, rim, underside', () => {
        for (const [face, side] of [['outer', 'outer'], ['inner', 'inner'], ['top', 'rim'], ['bottom', 'under']] as const) {
          const t = tally(m, paintWith(m, [reg(d, 'face', 2, { face })]));
          expect(Math.abs(area(t, side) - t.sideTotal[side]) / t.sideTotal[side], `${face} covers its surface`).toBeLessThan(1e-6);
          expect(t.area - area(t, side), `${face} leaves the others alone`).toBeLessThan(1e-6);
        }
      });
      it('stripes limited to one side colour only that side', () => {
        const t = tally(m, paintWith(m, [reg(d, 'stripes', 2, { count: 12, duty: 0.5, from: 0, to: H, only: 'inner' })]));
        expect(area(t, 'inner')).toBeGreaterThan(0); expect(area(t, 'outer', 'rim', 'under')).toBe(0);
      });
      it('erasing with the body colour restores exactly, and the later stroke wins where two overlap', () => {
        const p = clickOn(m, 'outer', H * 0.5, 0), a = brush(d, 2, { r: 8, p }), e = brush(d, 1, { r: 8, p }), b = brush(d, 3, { r: 4, p });
        expect(tally(m, paintWith(m, [a, e])).total).toBe(0);
        const s = paintWith(m, [a, b]); expect(tally(m, s, 3).total).toBeGreaterThan(0); expect(tally(m, s, 2).total).toBeGreaterThan(0);
        for (let i = 0; i < m.n; i++) if (s[i] === 3) expect(m.tris[i].side).toBe('outer');
      });
    });
  }
});

describe('paint isolation on a coaster set', () => {
  const d = make('coaster', (c) => { c.coaster!.count = 2; c.coaster!.caseOn = true; });
  const m = meshOf(d), plate = m.ranges.find((r) => r.part === 'plate-1')!;
  const per = (s: Uint8Array) => Object.fromEntries(m.ranges.map((r) => { let n = 0; for (let t = r.from; t < r.to; t++) if (s[t] === 2) n++; return [r.part, n]; }));
  let best = -1, bz = -1e9; for (let t = plate.from; t < plate.to; t++) { const c = m.tris[t].c; if (m.tris[t].n[2] > 0.9 && Math.hypot(c[0] - plate.ox, c[1] - plate.oy) < 10 && c[2] > bz) { bz = c[2]; best = t; } }
  const tt = m.tris[best], p = [tt.c[0] - plate.ox, tt.c[1] - plate.oy, tt.c[2], ...tt.n];
  it('strokes and fills on a plate leave the case alone', () => {
    for (const r of [brush(d, 2, { r: 8, p }, 'plate-1'), brush(d, 2, { r: 8, p, s: true }, 'plate-1'), brush(d, 2, { r: 3, p, v: 'col' }, 'plate-1'), fill(d, 2, 30, p, false, 'plate-1'), fill(d, 2, 60, p, false, 'plate-1')]) {
      const c = per(paintWith(m, [r])); expect(c['plate-1']).toBeGreaterThan(0); expect(c['case-floor'] + c['case-wall']).toBe(0);
    }
  });
  it('a band, stripes or face limited to a part colour only that part', () => {
    for (const [part, other] of [['plates', ['case-floor', 'case-wall']], ['case', ['plate-1']]] as const)
      for (const r of [reg(d, 'band', 2, { from: 0, to: 4, part }), reg(d, 'stripes', 2, { count: 8, duty: 0.5, from: 0, to: 100, part }), reg(d, 'face', 2, { face: 'top', part })]) {
        const c = per(paintWith(m, [r])); expect(Object.values(c).reduce((a, b) => a + b, 0)).toBeGreaterThan(0); for (const o of other) expect(c[o], `${r.kind} on ${part} reaches ${o}`).toBe(0);
      }
  });
});
