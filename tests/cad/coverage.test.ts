import { it } from 'vitest';
import { PATTERNS } from '../../src/workbench/reliefs';
import { patternGeo } from '../../src/workbench/patterngeo';
it('coverage', () => {
  const rows: Record<string, string[]> = { exact: [], hybrid: [], smooth: [], raised: [] };
  for (const p of PATTERNS) {
    let g; try { g = patternGeo(p.id, 1, 'x'); } catch { g = null; }
    if (!g || !g.sharp) rows.smooth.push(p.id); else if (g.hybrid) rows.hybrid.push(p.id); else if (Math.abs(g.base) > 0.06) rows.raised.push(p.id); else rows.exact.push(p.id);
  }
  console.log('TOTAL', PATTERNS.length, 'exact', rows.exact.length, 'hybrid', rows.hybrid.length, 'smooth', rows.smooth.length, 'raised-base', rows.raised.length);
  console.log('EXACT:', rows.exact.join(' ')); console.log('HYBRID:', rows.hybrid.join(' ')); console.log('SMOOTH:', rows.smooth.join(' ')); console.log('RAISED:', rows.raised.join(' '));
}, 280000);
