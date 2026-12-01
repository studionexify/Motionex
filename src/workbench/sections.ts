// Where a section has corners or cusps: the angular patches a wall (or a plate outline) is cut into so every corner stays sharp.
import type { Design } from './design';
const TAU = Math.PI * 2;

// ── angular patches of a wall (in the untwisted pattern frame `a`)
export interface APatch { c0: number; c1: number; strip: boolean; a0: number; a1: number }
export interface ASpec { ncol: number; patches: APatch[]; nudge: boolean; /** samples clustered towards each patch end (sections with cusps of infinite slope: petal, flower, fluted) */ graded?: boolean }

/** Where the section has corners or cusps; the wall is cut there so every one stays a sharp edge. */
export function angularSpec(d: Pick<Design, 'section' | 'sides'>): ASpec {
  const n = Math.max(3, Math.round(d.sides));
  if (d.section === 'teeth') {
    const step = TAU / n, patches: APatch[] = [];
    for (let k = 0; k < n; k++) {
      patches.push({ c0: 2 * k, c1: 2 * k + 1, strip: false, a0: k * step, a1: (k + 1) * step });
      patches.push({ c0: 2 * k + 1, c1: (2 * k + 2) % (2 * n), strip: true, a0: (k + 1) * step, a1: (k + 1) * step });
    }
    return { ncol: 2 * n, patches, nudge: true };
  }
  let breaks: number[];
  switch (d.section) {
    case 'faceted': breaks = Array.from({ length: n }, (_, k) => (k * TAU) / n); break;
    case 'star': breaks = Array.from({ length: 2 * n }, (_, k) => (k * Math.PI) / n); break;
    case 'petal': case 'flower': breaks = Array.from({ length: n }, (_, k) => ((2 * k + 1) * Math.PI) / n); break;
    case 'fluted': breaks = Array.from({ length: 2 * n }, (_, k) => ((Math.PI / 2 + k * Math.PI) / n)); break;
    case 'square': breaks = Array.from({ length: 8 }, (_, k) => (k * Math.PI) / 4); break;
    default: breaks = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  }
  breaks = [...new Set(breaks.map((b) => Math.round(((b % TAU) + TAU) % TAU * 1e12) / 1e12))].sort((x, y) => x - y);
  if (breaks[0] > 1e-9) breaks.unshift(0);
  const patches = breaks.map((b, j) => ({ c0: j, c1: (j + 1) % breaks.length, strip: false, a0: b, a1: j + 1 < breaks.length ? breaks[j + 1] : TAU }));
  return { ncol: breaks.length, patches, nudge: false, graded: d.section === 'petal' || d.section === 'flower' || d.section === 'fluted' };
}
export const uniformSpec = (n: number): ASpec => ({ ncol: n, nudge: false, patches: Array.from({ length: n }, (_, j) => ({ c0: j, c1: (j + 1) % n, strip: false, a0: (j * TAU) / n, a1: ((j + 1) * TAU) / n })) });

