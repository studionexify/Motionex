// Keychains: artwork (a generated raster, as an SVG or picture import gives) becomes one closed solid with a ring hole.
import { describe, expect, it } from 'vitest';
import { defaultDesign } from '../../src/workbench/design';
import { exportSolids } from '../../src/workbench/meshbuild';
import { bytesToMap } from '../../src/workbench/reliefs';
import { edgeReport, weld } from '../../src/io/modelexport';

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
});
