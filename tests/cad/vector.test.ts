import { describe, expect, it } from 'vitest';
import { DOMParser as XmlDom } from '@xmldom/xmldom';
import { normaliseLoops, parseDxf, parseSvg } from '../../src/cad/vectorImport';
import { loopPoints, polyArea } from '../../src/cad/trace';

(globalThis as { DOMParser?: unknown }).DOMParser ??= XmlDom;
const area = (l: Parameters<typeof loopPoints>[0]) => polyArea(loopPoints(l, 64));

describe('vector import', () => {
  it('SVG: circle with a square hole, a heart-ish curve path, arcs keep exact', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <path d="M 50 10 A 40 40 0 1 1 49.99 10 Z M 30 30 L 70 30 L 70 70 L 30 70 Z"/>
      <path transform="translate(120 0)" d="M 0 50 C 0 0, 50 0, 50 50 S 100 100, 50 100 Q 0 100, 0 50 Z"/>
    </svg>`;
    const v = parseSvg(svg); expect(v.loops.length).toBe(3);
    const n = normaliseLoops(v, true);
    const areas = n.loops.map(area);
    console.log('areas', areas.map((a) => a.toFixed(4)), 'kinds', n.loops.map((l) => [...new Set(l.segs.map((s) => s.k))].join('')));
    expect(areas.filter((a) => a < 0).length).toBe(1);   // the square hole inside the circle runs clockwise
    expect(areas.filter((a) => a > 0).length).toBe(2);
  });
  it('DXF: lines + arcs chained into a closed outline, circle, bulge polyline', () => {
    const e = (t: string, g: [number, number | string][]) => `0\n${t}\n` + g.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
    const dxf = '0\nSECTION\n2\nENTITIES\n' +
      e('LINE', [[10, 0], [20, 0], [11, 10], [21, 0]]) + e('ARC', [[10, 10], [20, 5], [40, 5], [50, -90], [51, 90]]) + e('LINE', [[10, 10], [20, 10], [11, 0], [21, 10]]) + e('LINE', [[10, 0], [20, 10], [11, 0], [21, 0]]) +
      e('CIRCLE', [[10, 30], [20, 5], [40, 3]]) +
      e('LWPOLYLINE', [[70, 1], [10, 50], [20, 0], [42, 1], [10, 60], [20, 0], [42, 1]]) + '0\nENDSEC\n0\nEOF\n';
    const v = parseDxf(dxf); console.log('dxf loops', v.loops.length, v.notes.join('; '), v.loops.map((l) => area(l).toFixed(3)));
    expect(v.loops.length).toBe(3);
  });
});
