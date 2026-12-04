// A coaster set (case at the origin, four plates beside it: 327 x 210 mm) must open inside the bed, extra pieces on a second plate.
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { layoutPlates, writeModel, type Solid } from '../../src/io/modelexport';

const box = (name: string, x0: number, y0: number, w: number, h: number): Solid => {
  const x1 = x0 + w, y1 = y0 + h, c = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, 4], [x1, y0, 4], [x1, y1, 4], [x0, y1, 4]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const soup = new Float32Array(f.length * 9); f.forEach((t, i) => t.forEach((k, j) => soup.set(c[k], i * 9 + j * 3)));
  return { name, soup, slots: new Uint8Array(12).fill(2) };
};
const set = (): Solid[] => [box('case-floor', -53, -52, 107, 105), box('case-wall', -53, -45, 107, 97), box('plate-1', 65, -49, 100, 98), box('plate-2', 173, -49, 100, 98), box('plate-3', 65, 59, 100, 98), box('plate-4', 173, 59, 100, 98)];

describe('3MF layout', () => {
  it('fits every piece on a 256 mm plate, the case parts together, over two plates', () => {
    const s = set(), L = layoutPlates(s);
    expect(L.count).toBe(2);
    expect(L.plate[0]).toBe(L.plate[1]);   // case floor and wall stay on one plate
    s.forEach((p, i) => {
      const xs: number[] = [], ys: number[] = []; for (let k = 0; k < p.soup.length; k += 3) { xs.push(p.soup[k] + L.move[i][0]); ys.push(p.soup[k + 1] + L.move[i][1]); }
      const ox = (L.plate[i] % 2) * 256 * 1.2;
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(ox); expect(Math.max(...xs)).toBeLessThanOrEqual(ox + 256);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0); expect(Math.max(...ys)).toBeLessThanOrEqual(256);
    });
    expect(L.move[0][0] - L.move[1][0]).toBeCloseTo(0); expect(L.move[0][1] - L.move[1][1]).toBeCloseTo(0);
  });
  it('the Bambu project lists both plates and a 256 mm bed', async () => {
    const z = await JSZip.loadAsync((await writeModel(set(), '3mf', 's', { palette: ['#ece6dc', '#c8452d'] })).data);
    expect((await z.file('Metadata/model_settings.config')!.async('string')).match(/<plate>/g)!.length).toBe(2);
    expect(JSON.parse(await z.file('Metadata/project_settings.config')!.async('string')).printable_area[2]).toBe('256x256');
  });
});
