// Keychains: artwork (a generated raster, as an SVG or picture import gives) becomes one closed solid with a ring hole.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { exportSolids } from '../../src/workbench/meshbuild';
import { bytesToMap } from '../../src/workbench/reliefs';
import { edgeReport, weld } from '../../src/io/modelexport';
import { keychainSize } from '../../src/workbench/keychain';

// a dark disc with a bar sticking out, on white (255 = dark = raised, as fileToMap gives)
const W = 120, H = 80, px = new Uint8Array(W * H);
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) px[j * W + i] = Math.hypot(i - 50, j - 40) < 30 || (j > 34 && j < 46 && i < 110) ? 255 : 0;

describe('keychain', () => {
  for (const backing of ['outline', 'rect', 'circle'] as const) it(`${backing} backing exports a closed mesh`, () => {
    const d = defaultDesign('keychain'); d.keychain!.map = bytesToMap(W, H, px); d.keychain!.backing = backing;
    const [s] = exportSolids(d);
    expect(s.soup.length / 9).toBeGreaterThan(100);
    expect(edgeReport(weld(s.soup)).open).toBe(0);
    let top = 0; for (let k = 2; k < s.soup.length; k += 3) top = Math.max(top, s.soup[k]);
    expect(top).toBeCloseTo(3, 3);                                 // base 2 + relief 1
    expect(s.slots?.some((v) => v === 2)).toBe(true);              // artwork painted in colour 2
  });
  it('no picture yet: a plain plate with the hole', () => {
    const [s] = exportSolids(defaultDesign('keychain'));
    expect(edgeReport(weld(s.soup)).open).toBe(0);
  });
  const zr = (soup: Float32Array) => { let lo = Infinity, hi = -Infinity; for (let k = 2; k < soup.length; k += 3) { lo = Math.min(lo, soup[k]); hi = Math.max(hi, soup[k]); } return [lo, hi]; };
  for (const backing of ['rect', 'capsule', 'circle', 'oval', 'hexagon', 'star', 'heart', 'outline'] as const)
    for (const mode of ['raised', 'engraved', 'cut'] as const)
      for (const border of [0, 1.5]) it(`${backing} · ${mode} · border ${border} is watertight`, () => {
        const d = defaultDesign('keychain'), k = d.keychain!;
        Object.assign(k, { map: bytesToMap(W, H, px), backing, mode, border, borderH: 0.8, holeKind: backing === 'star' ? 'tab' : 'inside' });
        if (mode === 'engraved') d.paint!.regions[0].relief = 'recessed';
        const [s] = exportSolids(d);
        expect(edgeReport(weld(s.soup)).open).toBe(0);
        const [lo, hi] = zr(s.soup);
        expect(lo).toBeCloseTo(0, 4);
        expect(hi).toBeCloseTo(mode === 'raised' ? 3 : border ? 2.8 : 2, 3);
        if (mode !== 'cut') expect(s.slots?.some((v) => v === 2)).toBe(true);
      });
  it('fixed plate size and the overall dimensions agree with the mesh', () => {
    const d = defaultDesign('keychain'), k = d.keychain!;
    Object.assign(k, { map: bytesToMap(W, H, px), backing: 'rect', plateW: 60, plateH: 30, holePos: 'none' });
    const [s] = exportSolids(d); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < s.soup.length; i += 3) { x0 = Math.min(x0, s.soup[i]); x1 = Math.max(x1, s.soup[i]); y0 = Math.min(y0, s.soup[i + 1]); y1 = Math.max(y1, s.soup[i + 1]); }
    expect(x1 - x0).toBeCloseTo(60, 1); expect(y1 - y0).toBeCloseTo(30, 1);
    const z = keychainSize(k); expect(z.w).toBeCloseTo(60, 6); expect(z.h).toBeCloseTo(30, 6); expect(z.t).toBeCloseTo(3, 6);
  });
  it('an old saved keychain (no new fields) still builds', () => {
    const d = defaultDesign('keychain'); d.keychain = { width: 50, base: 2, relief: 1, hole: 4, holePos: 'tl', backing: 'rect', invert: false, map: bytesToMap(W, H, px) };
    const [s] = exportSolids(d); expect(edgeReport(weld(s.soup)).open).toBe(0);
  });
});
