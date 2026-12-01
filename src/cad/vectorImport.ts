// Exact vector reliefs: SVG and DXF drawings read as closed loops of lines, circular arcs and Bézier curves (never a bitmap).
// The loops are scaled to the unit square (u right, v up) that one relief tile occupies, and nested so that every loop
// at an even depth is an outer boundary (counter-clockwise) and every loop at an odd depth a hole (clockwise): the even-odd rule.
import { bezierSegs, circleLoop, type Loop, type P2, type Seg } from './curves';
import { loopPoints, polyArea } from './trace';

export interface VectorRelief { loops: Loop[]; /** what was left out (open strokes, unsupported entities) */ notes: string[] }

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
type M = [number, number, number, number, number, number];   // a b c d e f: x' = a x + c y + e, y' = b x + d y + f
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m: M, p: P2): P2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
const similar = (m: M) => Math.abs(Math.hypot(m[0], m[1]) - Math.hypot(m[2], m[3])) < 1e-9 * Math.max(1, Math.hypot(m[0], m[1])) && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * Math.max(1, m[0] * m[0] + m[1] * m[1]);

function parseTransform(t: string | null): M {
  let m = I;
  if (!t) return m;
  for (const [, fn, args] of t.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
    if (fn === 'matrix' && a.length === 6) m = mul(m, a as M);
    else if (fn === 'translate') m = mul(m, [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]);
    else if (fn === 'scale') m = mul(m, [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]);
    else if (fn === 'rotate') { const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), cx = a[1] ?? 0, cy = a[2] ?? 0; m = mul(m, [1, 0, 0, 1, cx, cy]); m = mul(m, [c, s, -s, c, 0, 0]); m = mul(m, [1, 0, 0, 1, -cx, -cy]); }
    else if (fn === 'skewX') m = mul(m, [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]);
    else if (fn === 'skewY') m = mul(m, [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]);
  }
  return m;
}

/** A path under construction: the current sub-path as segments in the output space. */
class Pen {
  loops: Loop[] = []; open = 0;
  private start: P2 | null = null; private cur: P2 = [0, 0]; private segs: Seg[] = [];
  constructor(private m: M) {}
  move(p: P2) { this.finish(false); this.start = ap(this.m, p); this.cur = this.start; }
  // pieces that are a point or a straight line are kept as exact lines (font files are full of zero-length and collinear curve pieces)
  private same(a: P2, b: P2) { return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 * Math.max(1, Math.abs(b[0]), Math.abs(b[1])); }
  private straight(pts: P2[]) { const a = pts[0], b = pts[pts.length - 1], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey); if (l < 1e-12) return false; return pts.slice(1, -1).every((q) => Math.abs((q[0] - a[0]) * ey - (q[1] - a[1]) * ex) / l < 1e-9 * Math.max(1, l)) && pts.slice(1, -1).every((q) => ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / (l * l) >= -1e-9 && ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / (l * l) <= 1 + 1e-9); }
  line(p: P2) { const q = ap(this.m, p); if (!this.same(this.cur, q)) this.segs.push({ k: 'L', to: q }); this.cur = q; }
  cubic(c1: P2, c2: P2, p: P2) {
    const q = ap(this.m, p), a = ap(this.m, c1), b = ap(this.m, c2);
    if (this.same(this.cur, q) && this.same(this.cur, a) && this.same(this.cur, b)) return;
    if (this.straight([this.cur, a, b, q])) this.segs.push({ k: 'L', to: q }); else this.segs.push({ k: 'B', c1: a, c2: b, to: q });
    this.cur = q;
  }
  quad(c: P2, p: P2) {
    const q = ap(this.m, p), a = ap(this.m, c);
    if (this.same(this.cur, q) && this.same(this.cur, a)) return;
    if (this.straight([this.cur, a, q])) this.segs.push({ k: 'L', to: q }); else this.segs.push({ k: 'P', ctrl: [a, q], to: q });
    this.cur = q;
  }
  /** SVG elliptical arc from the current (untransformed) point `from` to p. */
  arc(from: P2, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, p: P2) {
    if (rx === 0 || ry === 0) { this.line(p); return; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (from[0] - p[0]) / 2, dy = (from[1] - p[1]) / 2, x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
    const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry); if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den)), cxp = (co * rx * y1) / ry, cyp = (-co * ry * x1) / rx;
    const cx = cp * cxp - sp * cyp + (from[0] + p[0]) / 2, cy = sp * cxp + cp * cyp + (from[1] + p[1]) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const th1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry); let dth = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
    if (!sweep && dth > 0) dth -= 2 * Math.PI; else if (sweep && dth < 0) dth += 2 * Math.PI;
    const at = (t: number): P2 => { const a = th1 + dth * t, ex = rx * Math.cos(a), ey = ry * Math.sin(a); return [cp * ex - sp * ey + cx, sp * ex + cp * ey + cy]; };
    if (Math.abs(rx - ry) < 1e-9 * rx && similar(this.m)) { // a circular arc stays an exact arc under a similarity
      const pieces = Math.max(1, Math.ceil(Math.abs(dth) / Math.PI));
      for (let k = 0; k < pieces; k++) this.segs.push({ k: 'A', mid: ap(this.m, at((k + 0.5) / pieces)), to: ap(this.m, at((k + 1) / pieces)) });
      this.cur = ap(this.m, p); return;
    }
    const tr = (t: number) => ap(this.m, at(t));
    for (const s of bezierSegs(tr, 0, 1)) this.segs.push(s);
    this.cur = ap(this.m, p);
  }
  close() { this.finish(true); }
  finish(closed: boolean) {
    if (this.start && this.segs.length) {
      const near = Math.hypot(this.cur[0] - this.start[0], this.cur[1] - this.start[1]) < 1e-6;
      if (closed || near) { if (!near) this.segs.push({ k: 'L', to: this.start }); else { const l = this.segs[this.segs.length - 1]; l.to = this.start; if (l.k === 'P') l.ctrl[l.ctrl.length - 1] = this.start; } this.loops.push({ start: this.start, segs: this.segs }); }
      else this.open++;
    }
    this.segs = []; if (closed && this.start) this.cur = this.start; if (!closed) this.start = null;
  }
}

function runPath(d: string, m: M, pen: Pen) {
  const tok = [...d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g)].map((x) => x[1] ?? Number(x[2]));
  let i = 0, cmd = '', cur: P2 = [0, 0], start: P2 = [0, 0], lastC: P2 | null = null, lastQ: P2 | null = null;
  const num = () => tok[i++] as unknown as number, flag = () => { const v = tok[i++] as unknown as number; return v !== 0; };
  void m;
  while (i < tok.length) {
    if (typeof tok[i] === 'string') cmd = tok[i++] as string;
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase(), ox = rel ? cur[0] : 0, oy = rel ? cur[1] : 0;
    if (C === 'Z') { pen.close(); cur = start; lastC = lastQ = null; continue; }
    if (C === 'M') { cur = [ox + num(), oy + num()]; start = cur; pen.move(cur); cmd = rel ? 'l' : 'L'; lastC = lastQ = null; continue; }
    if (C === 'L') { cur = [ox + num(), oy + num()]; pen.line(cur); lastC = lastQ = null; }
    else if (C === 'H') { cur = [rel ? cur[0] + num() : num(), cur[1]]; pen.line(cur); lastC = lastQ = null; }
    else if (C === 'V') { cur = [cur[0], rel ? cur[1] + num() : num()]; pen.line(cur); lastC = lastQ = null; }
    else if (C === 'C') { const c1: P2 = [ox + num(), oy + num()], c2: P2 = [ox + num(), oy + num()], p: P2 = [ox + num(), oy + num()]; pen.cubic(c1, c2, p); cur = p; lastC = c2; lastQ = null; }
    else if (C === 'S') { const c1: P2 = lastC ? [2 * cur[0] - lastC[0], 2 * cur[1] - lastC[1]] : cur, c2: P2 = [ox + num(), oy + num()], p: P2 = [ox + num(), oy + num()]; pen.cubic(c1, c2, p); cur = p; lastC = c2; lastQ = null; }
    else if (C === 'Q') { const c: P2 = [ox + num(), oy + num()], p: P2 = [ox + num(), oy + num()]; pen.quad(c, p); cur = p; lastQ = c; lastC = null; }
    else if (C === 'T') { const c: P2 = lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur, p: P2 = [ox + num(), oy + num()]; pen.quad(c, p); cur = p; lastQ = c; lastC = null; }
    else if (C === 'A') { const rx = num(), ry = num(), ph = num(), la = flag(), sw = flag(), p: P2 = [ox + num(), oy + num()]; pen.arc(cur, rx, ry, ph, la, sw, p); cur = p; lastC = lastQ = null; }
    else break;
  }
  pen.finish(false);
}

/** SVG text → closed loops in SVG user units (y down). Paths, rect, circle, ellipse, polygon; open strokes are reported, not built. */
export function parseSvg(text: string): VectorRelief {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml'), notes: string[] = [];
  const loops: Loop[] = []; let open = 0, skippedText = 0;
  const walk = (el: Element, inherited: M) => {
    const m = mul(inherited, parseTransform(el.getAttribute('transform')));
    const tag = el.localName, num = (n: string, d = 0) => Number(el.getAttribute(n) ?? d);
    const pen = new Pen(m);
    if (tag === 'path') runPath(el.getAttribute('d') ?? '', m, pen);
    else if (tag === 'rect') {
      const x = num('x'), y = num('y'), w = num('width'), h = num('height'); let rx = num('rx', NaN), ry = num('ry', NaN);
      if (Number.isNaN(rx)) rx = Number.isNaN(ry) ? 0 : ry; if (Number.isNaN(ry)) ry = rx; rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      pen.move([x + rx, y]); pen.line([x + w - rx, y]); if (rx) pen.arc([x + w - rx, y], rx, ry, 0, false, true, [x + w, y + ry]); pen.line([x + w, y + h - ry]);
      if (rx) pen.arc([x + w, y + h - ry], rx, ry, 0, false, true, [x + w - rx, y + h]); pen.line([x + rx, y + h]); if (rx) pen.arc([x + rx, y + h], rx, ry, 0, false, true, [x, y + h - ry]);
      pen.line([x, y + ry]); if (rx) pen.arc([x, y + ry], rx, ry, 0, false, true, [x + rx, y]); pen.close();
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = num('cx'), cy = num('cy'), rx = tag === 'circle' ? num('r') : num('rx'), ry = tag === 'circle' ? num('r') : num('ry');
      pen.move([cx + rx, cy]); pen.arc([cx + rx, cy], rx, ry, 0, false, true, [cx - rx, cy]); pen.arc([cx - rx, cy], rx, ry, 0, false, true, [cx + rx, cy]); pen.close();
    } else if (tag === 'polygon' || tag === 'polyline') {
      const v = (el.getAttribute('points') ?? '').split(/[\s,]+/).filter(Boolean).map(Number), pts: P2[] = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
      if (pts.length > 2) { pen.move(pts[0]); pts.slice(1).forEach((p) => pen.line(p)); if (tag === 'polygon') pen.close(); else pen.finish(false); }
    } else if (tag === 'line') open++;
    else if (tag === 'text') skippedText++;
    loops.push(...pen.loops); open += pen.open;
    for (const ch of Array.from(el.children)) if (!['defs', 'clipPath', 'mask', 'symbol', 'style', 'metadata'].includes(ch.localName)) walk(ch, m);
  };
  walk(doc.documentElement, I);
  if (open) notes.push(`${open} open stroke${open > 1 ? 's were' : ' was'} left out (only closed shapes become relief)`);
  if (skippedText) notes.push('SVG <text> was left out: convert it to outlines first');
  return { loops, notes };
}

/** DXF text → closed loops (y up). LINE, ARC, CIRCLE, LWPOLYLINE and POLYLINE (with bulges) are exact; entities are chained into loops at shared end points. */
export function parseDxf(text: string): VectorRelief {
  const lines = text.split(/\r?\n/), pairs: [number, string][] = [], notes: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  type Piece = { a: P2; b: P2; seg: Seg };   // one open piece from a to b
  const pieces: Piece[] = [], loops: Loop[] = []; let i = 0, skipped = 0;
  while (i < pairs.length && !(pairs[i][0] === 2 && pairs[i][1] === 'ENTITIES')) i++;
  // a bulge is tan(θ/4) of the included angle; positive = counter-clockwise, so the arc bows to the right of a→b
  const bulgeSeg = (a: P2, b: P2, bulge: number): Seg => {
    if (Math.abs(bulge) < 1e-12) return { k: 'L', to: b };
    const dx = b[0] - a[0], dy = b[1] - a[1], ch = Math.hypot(dx, dy), sag = (ch / 2) * Math.abs(bulge), sgn = Math.sign(bulge);
    return { k: 'A', mid: [(a[0] + b[0]) / 2 + sgn * (dy / ch) * sag, (a[1] + b[1]) / 2 - sgn * (dx / ch) * sag], to: b };
  };
  let poly: { pts: P2[]; bul: number[]; closed: boolean } | null = null;
  const flushPoly = () => {
    if (!poly) return; const n = poly.pts.length, last = poly.closed ? n : n - 1;
    for (let k = 0; k < last; k++) { const a = poly.pts[k], b = poly.pts[(k + 1) % n]; pieces.push({ a, b, seg: bulgeSeg(a, b, poly.bul[k] ?? 0) }); }
    poly = null;
  };
  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 0) {
      const type = val; i++;
      const e: Record<number, number[]> = {};
      while (i < pairs.length && pairs[i][0] !== 0) { const [c, v] = pairs[i]; (e[c] ??= []).push(parseFloat(v)); i++; }
      const g = (c: number, k = 0) => e[c]?.[k] ?? 0;
      if (type === 'LINE') pieces.push({ a: [g(10), g(20)], b: [g(11), g(21)], seg: { k: 'L', to: [g(11), g(21)] } });
      else if (type === 'ARC') {
        const c: P2 = [g(10), g(20)], r = g(40), a0 = (g(50) * Math.PI) / 180; let a1 = (g(51) * Math.PI) / 180; if (a1 <= a0) a1 += 2 * Math.PI;
        const pt = (t: number): P2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
        pieces.push({ a: pt(a0), b: pt(a1), seg: { k: 'A', mid: pt((a0 + a1) / 2), to: pt(a1) } });
      } else if (type === 'CIRCLE') { const r = g(40), cl = circleLoop(r); loops.push({ start: [cl.start[0] + g(10), cl.start[1] + g(20)], segs: cl.segs.map((s) => (s.k === 'A' ? { k: 'A', mid: [s.mid[0] + g(10), s.mid[1] + g(20)], to: [s.to[0] + g(10), s.to[1] + g(20)] } : s) as Seg) }); }
      else if (type === 'LWPOLYLINE') {
        const xs = e[10] ?? [], ys = e[20] ?? [], bul: number[] = []; // bulges are group 42, listed per vertex in order; vertices without one are missing: rebuild by scanning the raw pairs is not possible here, so use equal-length fallback
        void bul;
        poly = { pts: xs.map((x, k) => [x, ys[k] ?? 0] as P2), bul: (e[42] && e[42].length === xs.length) ? e[42] : new Array(xs.length).fill(0), closed: (g(70) & 1) === 1 };
        if ((e[42]?.length ?? 0) && e[42].length !== xs.length) notes.push('some polyline segments have bulges that could not be matched to their vertices and are straight');
        flushPoly();
      } else if (type === 'POLYLINE') poly = { pts: [], bul: [], closed: (g(70) & 1) === 1 };
      else if (type === 'VERTEX' && poly) { poly.pts.push([g(10), g(20)]); poly.bul.push(g(42)); }
      else if (type === 'SEQEND') flushPoly();
      else if (type === 'ENDSEC') break;
      else if (['SPLINE', 'ELLIPSE', 'TEXT', 'MTEXT', 'HATCH', 'INSERT'].includes(type)) skipped++;
      continue;
    }
    i++;
  }
  if (skipped) notes.push(`${skipped} SPLINE/ELLIPSE/TEXT/HATCH/INSERT entit${skipped > 1 ? 'ies were' : 'y was'} left out`);
  // chain the open pieces into closed loops at shared end points
  const eps = 1e-6 * Math.max(1, ...pieces.flatMap((p) => [Math.abs(p.a[0]), Math.abs(p.a[1])]));
  const same = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps;
  const rev = (p: Piece): Piece => ({ a: p.b, b: p.a, seg: revSeg(p.seg, p.a, p.b) });
  const used = new Array(pieces.length).fill(false); let openChains = 0;
  for (let s = 0; s < pieces.length; s++) {
    if (used[s]) continue; used[s] = true;
    const chain = [pieces[s]];
    for (let guard = 0; guard < pieces.length; guard++) {
      const tail = chain[chain.length - 1].b; if (same(tail, chain[0].a)) break;
      let found = false;
      for (let k = 0; k < pieces.length; k++) { if (used[k]) continue; if (same(pieces[k].a, tail)) { chain.push(pieces[k]); used[k] = true; found = true; break; } if (same(pieces[k].b, tail)) { chain.push(rev(pieces[k])); used[k] = true; found = true; break; } }
      if (!found) break;
    }
    if (same(chain[chain.length - 1].b, chain[0].a)) loops.push({ start: chain[0].a, segs: chain.map((p) => p.seg) }); else openChains++;
  }
  if (openChains) notes.push(`${openChains} open chain${openChains > 1 ? 's were' : ' was'} left out (only closed outlines become relief)`);
  return { loops, notes };
}
function revSeg(s: Seg, from: P2, to: P2): Seg {
  if (s.k === 'L') return { k: 'L', to: from };
  if (s.k === 'A') return { k: 'A', mid: s.mid, to: from };
  if (s.k === 'B') return { k: 'B', c1: s.c2, c2: s.c1, to: from };
  void to; return { k: 'P', ctrl: [...s.ctrl.slice(0, -1)].reverse().concat([from]), to: from };
}
export function reverseLoop(lp: Loop): Loop {
  const pts: P2[] = [lp.start]; for (const sg of lp.segs) pts.push(sg.to);
  return { start: lp.start, segs: lp.segs.map((sg, k) => revSeg(sg, pts[k], pts[k + 1])).reverse() };
}

/** Scale loops to the unit square (stretched, as a relief tile is) with v up, then orient them by even-odd nesting. `flipY` for SVG (y down). */
export function normaliseLoops(v: VectorRelief, flipY: boolean, margin = 0): VectorRelief {
  if (!v.loops.length) return v;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const pts = v.loops.map((l) => loopPoints(l, 24));
  for (const p of pts) for (const [x, y] of p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const w = Math.max(1e-9, x1 - x0), h = Math.max(1e-9, y1 - y0);
  const k = 1 - 2 * margin, f = (p: P2): P2 => [margin + (k * (p[0] - x0)) / w, margin + (k * (flipY ? y1 - p[1] : p[1] - y0)) / h];
  const mapLoop = (lp: Loop): Loop => ({ start: f(lp.start), segs: lp.segs.map((s) => s.k === 'L' ? { k: 'L', to: f(s.to) } : s.k === 'A' ? { k: 'A', mid: f(s.mid), to: f(s.to) } : s.k === 'B' ? { k: 'B', c1: f(s.c1), c2: f(s.c2), to: f(s.to) } : { k: 'P', ctrl: s.ctrl.map(f), to: f(s.to) }) });
  // circular arcs only stay circles under a uniform stretch: a stretched arc becomes Bézier pieces
  const uniform = Math.abs(w - h) < 1e-9 * Math.max(w, h);
  const conv = (lp: Loop): Loop => (uniform ? mapLoop(lp) : mapLoop(arcsToBeziers(lp)));
  const loops = v.loops.map(conv), ps = loops.map((l) => loopPoints(l, 16));
  const inside = (p: P2, poly: P2[]) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1]) && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c; return c; };
  const out = loops.map((l, i) => {
    let depth = 0; for (let j = 0; j < loops.length; j++) if (j !== i && inside(ps[i][0], ps[j])) depth++;
    const ccw = polyArea(ps[i]) > 0, wantCcw = depth % 2 === 0;
    return ccw === wantCcw ? l : reverseLoop(l);
  });
  return { loops: out, notes: v.notes };
}
function arcsToBeziers(lp: Loop): Loop {
  const segs: Seg[] = []; let cur = lp.start;
  for (const s of lp.segs) {
    if (s.k !== 'A') { segs.push(s); cur = s.to; continue; }
    const [x1, y1] = cur, [x2, y2] = s.mid, [x3, y3] = s.to, d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
    if (Math.abs(d) < 1e-12) { segs.push({ k: 'L', to: s.to }); cur = s.to; continue; }
    const ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / d, uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / d;
    const r = Math.hypot(x1 - ux, y1 - uy), a1 = Math.atan2(y1 - uy, x1 - ux), am = Math.atan2(y2 - uy, x2 - ux), a3 = Math.atan2(y3 - uy, x3 - ux), n = (v: number) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const ccw = n(am - a1) < n(a3 - a1) || n(a3 - a1) === 0, span = ccw ? n(a3 - a1) || 2 * Math.PI : -(n(a1 - a3) || 2 * Math.PI);
    segs.push(...bezierSegs((t) => [ux + r * Math.cos(a1 + span * t), uy + r * Math.sin(a1 + span * t)], 0, 1)); cur = s.to;
  }
  return { start: lp.start, segs };
}
void sub;

/** A font glyph path (opentype.js commands, y down) as closed loops. */
export function pathToLoops(cmds: { type: string; x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number }[]): VectorRelief {
  const pen = new Pen(I);
  for (const c of cmds) {
    if (c.type === 'M') pen.move([c.x!, c.y!]);
    else if (c.type === 'L') pen.line([c.x!, c.y!]);
    else if (c.type === 'Q') pen.quad([c.x1!, c.y1!], [c.x!, c.y!]);
    else if (c.type === 'C') pen.cubic([c.x1!, c.y1!], [c.x2!, c.y2!], [c.x!, c.y!]);
    else if (c.type === 'Z') pen.close();
  }
  pen.finish(false);
  return { loops: pen.loops, notes: [] };
}
