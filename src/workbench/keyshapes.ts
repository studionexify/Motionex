// Keychain plate shapes: every shape is an exact outline polygon (straight edges and corners kept, curves sampled densely),
// built from its parameters: count (points, sides, petals…), ratio (inner radius, depth…) and rotation. Shapes made of
// several parts are drawn as signed-distance unions and traced once to their outline. The plate scales the outline to its box.
import { levelLoops, polyArea } from '../cad/trace';

type P = [number, number];
type Sd = (x: number, y: number) => number;
export interface KeyShape {
  id: string; name: string; cat: string;
  /** count parameter: default, min, max, label */
  n?: [number, number, number, string];
  /** ratio parameter: default, min, max, label */
  r?: [number, number, number, string];
  poly?: (n: number, r: number) => P[];
  sd?: (n: number, r: number) => Sd;
  /** auto plate box over the artwork box (artwork + margin) */
  grow?: number;
}

const TAU = Math.PI * 2;
const ring = (N: number, f: (t: number) => P): P[] => Array.from({ length: N }, (_, i) => f((i / N) * TAU));
const ngon = (n: number, r = 1, a0 = Math.PI / 2): P[] => ring(n, (t) => [r * Math.cos(t + a0), r * Math.sin(t + a0)]);
const starPts = (n: number, ri: number, a0 = Math.PI / 2): P[] => Array.from({ length: 2 * n }, (_, i) => { const t = (i * Math.PI) / n + a0, k = i % 2 ? ri : 1; return [k * Math.cos(t), k * Math.sin(t)] as P; });
const polar = (f: (t: number) => number, N = 240): P[] => ring(N, (t) => { const r = f(t); return [r * Math.cos(t), r * Math.sin(t)]; });
// signed distances
const sCircle = (cx: number, cy: number, r: number): Sd => (x, y) => Math.hypot(x - cx, y - cy) - r;
const sBox = (cx: number, cy: number, hx: number, hy: number, rr = 0): Sd => (x, y) => { const qx = Math.abs(x - cx) - hx + rr, qy = Math.abs(y - cy) - hy + rr; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr; };
const sEllipse = (cx: number, cy: number, a: number, b: number): Sd => (x, y) => (Math.hypot((x - cx) / a, (y - cy) / b) - 1) * Math.min(a, b);
const sPoly = (pts: P[]): Sd => { const f = pts.flat(); return (x, y) => polySd(f, x, y); };
const U = (...s: Sd[]): Sd => (x, y) => { let m = Infinity; for (const f of s) m = Math.min(m, f(x, y)); return m; };
const SUB = (a: Sd, b: Sd): Sd => (x, y) => Math.max(a(x, y), -b(x, y));
const I = (a: Sd, b: Sd): Sd => (x, y) => Math.max(a(x, y), b(x, y));

/** Exact signed distance to a polygon given as flat x,y pairs (negative inside). */
export function polySd(P: ArrayLike<number>, x: number, y: number) {
  const n = P.length / 2; let d = Infinity, s = 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = P[i * 2], ay = P[i * 2 + 1], bx = P[j * 2], by = P[j * 2 + 1], ex = bx - ax, ey = by - ay, wx = x - ax, wy = y - ay;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey || 1))), dx = wx - ex * t, dy = wy - ey * t;
    d = Math.min(d, dx * dx + dy * dy);
    const c1 = y >= ay, c2 = y < by, c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}

const shieldPts = (): P[] => { const side = Array.from({ length: 40 }, (_, i) => { const t = (i + 1) / 41; return [1 - t ** 1.8, 1 - 2.2 * t] as P; }); return [[-1, 1], [1, 1], ...side, [0, -1.2], ...side.map(([x, y]) => [-x, y] as P).reverse()]; };

export const KEY_SHAPES: KeyShape[] = [
  // ── Basic (rectangle, capsule and circle are exact primitives in keychain.ts)
  { id: 'rect', name: 'Rectangle', cat: 'Basic' },
  { id: 'capsule', name: 'Capsule', cat: 'Basic' },
  { id: 'circle', name: 'Circle', cat: 'Basic' },
  { id: 'oval', name: 'Oval', cat: 'Basic', poly: () => polar(() => 1, 192), grow: Math.SQRT2 },
  { id: 'arch', name: 'Arch', cat: 'Basic', poly: () => [[1, -1], ...Array.from({ length: 63 }, (_, i) => { const t = (i * Math.PI) / 62; return [Math.cos(t), Math.sin(t)] as P; }), [-1, -1]], grow: 1.25 },
  { id: 'egg', name: 'Egg', cat: 'Basic', poly: () => polar((t) => 1 + 0.18 * Math.sin(t), 192), grow: 1.4 },
  // ── Polygons
  { id: 'triangle', name: 'Triangle', cat: 'Polygons', poly: () => ngon(3), grow: 1.9 },
  { id: 'diamond', name: 'Diamond', cat: 'Polygons', poly: () => ngon(4), grow: 1.9 },
  { id: 'pentagon', name: 'Pentagon', cat: 'Polygons', poly: () => ngon(5), grow: 1.4 },
  { id: 'hexagon', name: 'Hexagon', cat: 'Polygons', poly: () => ngon(6), grow: 1.3 },
  { id: 'octagon', name: 'Octagon', cat: 'Polygons', poly: () => ngon(8, 1, Math.PI / 8), grow: 1.15 },
  { id: 'polygon', name: 'Any polygon', cat: 'Polygons', n: [7, 3, 24, 'Sides'], poly: (n) => ngon(n), grow: 1.3 },
  { id: 'parallelogram', name: 'Parallelogram', cat: 'Polygons', r: [0.3, 0, 0.8, 'Slant'], poly: (_, r) => [[-1, -1], [1 - r, -1], [1, 1], [-1 + r, 1]], grow: 1.2 },
  { id: 'trapezoid', name: 'Trapezoid', cat: 'Polygons', r: [0.6, 0.1, 1, 'Top width'], poly: (_, r) => [[-1, -1], [1, -1], [r, 1], [-r, 1]], grow: 1.3 },
  // ── Stars & bursts
  { id: 'star', name: 'Star', cat: 'Stars & bursts', n: [5, 3, 16, 'Points'], r: [0.5, 0.2, 0.9, 'Inner radius'], poly: (n, r) => starPts(n, r), grow: 2 },
  { id: 'star6', name: '6-point star', cat: 'Stars & bursts', n: [6, 3, 16, 'Points'], r: [0.58, 0.2, 0.9, 'Inner radius'], poly: (n, r) => starPts(n, r), grow: 1.7 },
  { id: 'sparkle', name: 'Sparkle', cat: 'Stars & bursts', n: [4, 3, 12, 'Points'], r: [0.3, 0.1, 0.8, 'Inner radius'], poly: (n, r) => starPts(n, r), grow: 2.2 },
  { id: 'burst', name: 'Burst', cat: 'Stars & bursts', n: [14, 6, 40, 'Points'], r: [0.8, 0.4, 0.95, 'Inner radius'], poly: (n, r) => starPts(n, r), grow: 1.5 },
  { id: 'seal', name: 'Seal', cat: 'Stars & bursts', n: [30, 12, 60, 'Points'], r: [0.9, 0.7, 0.98, 'Inner radius'], poly: (n, r) => starPts(n, r), grow: 1.5 },
  { id: 'sun', name: 'Sun', cat: 'Stars & bursts', n: [12, 6, 24, 'Rays'], r: [0.62, 0.4, 0.85, 'Disc size'], sd: (n, r) => U(sCircle(0, 0, r), sPoly(starPts(n, r * 0.92))), grow: 1.6 },
  { id: 'gear', name: 'Gear', cat: 'Stars & bursts', n: [10, 6, 30, 'Teeth'], r: [0.82, 0.6, 0.92, 'Root radius'], poly: (n, r) => { const pts: P[] = []; for (let i = 0; i < n; i++) for (const [f, k] of [[0, r], [0.2, r], [0.3, 1], [0.7, 1], [0.8, r]] as [number, number][]) { const t = ((i + f) * TAU) / n; pts.push([k * Math.cos(t), k * Math.sin(t)]); } return pts; }, grow: 1.5 },
  // ── Badges & tags
  { id: 'shield', name: 'Shield', cat: 'Badges & tags', poly: shieldPts, grow: 1.4 },
  { id: 'tag', name: 'Luggage tag', cat: 'Badges & tags', r: [0.45, 0.1, 0.9, 'Point length'], poly: (_, r) => [[-1 + r, -1], [1, -1], [1, 1], [-1 + r, 1], [-1, 0.35], [-1, -0.35]], grow: 1.25 },
  { id: 'label', name: 'Label', cat: 'Badges & tags', r: [0.25, 0.05, 0.6, 'Chamfer'], poly: (_, r) => [[-1 + r, -1], [1 - r, -1], [1, -1 + r], [1, 1 - r], [1 - r, 1], [-1 + r, 1], [-1, 1 - r], [-1, -1 + r]], grow: 1.1 },
  { id: 'ticket', name: 'Ticket', cat: 'Badges & tags', r: [0.3, 0.1, 0.6, 'Notch size'], sd: (_, r) => SUB(sBox(0, 0, 1.6, 1), U(sCircle(-1.6, 0, r), sCircle(1.6, 0, r))), grow: 1.25 },
  { id: 'banner', name: 'Banner', cat: 'Badges & tags', r: [0.35, 0.1, 0.8, 'Notch depth'], poly: (_, r) => [[-1, -1], [1, -1], [1 - r, 0], [1, 1], [-1, 1], [-1 + r, 0]], grow: 1.3 },
  { id: 'bookmark', name: 'Bookmark', cat: 'Badges & tags', r: [0.35, 0.1, 0.8, 'Notch depth'], poly: (_, r) => [[-1, -1], [0, -1 + r], [1, -1], [1, 1], [-1, 1]], grow: 1.2 },
  { id: 'scallop', name: 'Scalloped badge', cat: 'Badges & tags', n: [16, 6, 40, 'Scallops'], r: [0.07, 0.02, 0.2, 'Depth'], poly: (n, r) => polar((t) => 1 - r + r * Math.abs(Math.cos((t * n) / 2)) ** 0.5, n * 24), grow: 1.5 },
  { id: 'bubble', name: 'Speech bubble', cat: 'Badges & tags', sd: () => U(sBox(0, 0.15, 1.3, 0.85, 0.35), sPoly([[-0.7, -0.5], [-0.1, -0.5], [-0.9, -1.2]])), grow: 1.35 },
  { id: 'pin', name: 'Location pin', cat: 'Badges & tags', sd: () => U(sCircle(0, 0.35, 0.75), sPoly([[-0.66, 0.0], [0.66, 0.0], [0, -1.25]])), grow: 1.7 },
  // ── Nature
  { id: 'heart', name: 'Heart', cat: 'Nature', poly: () => ring(160, (t) => [16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]), grow: 1.6 },
  { id: 'flower', name: 'Flower', cat: 'Nature', n: [6, 3, 14, 'Petals'], r: [0.35, 0.1, 0.6, 'Petal depth'], poly: (n, r) => polar((t) => 1 - r + r * Math.abs(Math.cos((t * n) / 2)), n * 40), grow: 1.6 },
  { id: 'clover', name: 'Clover', cat: 'Nature', n: [4, 3, 6, 'Leaves'], sd: (n) => U(sCircle(0, 0, 0.35), ...Array.from({ length: n }, (_, i) => { const a = Math.PI / 2 + (i * TAU) / n; return sCircle(0.5 * Math.cos(a), 0.5 * Math.sin(a), 0.45); })), grow: 1.6 },
  { id: 'leaf', name: 'Leaf', cat: 'Nature', r: [0.5, 0.25, 0.9, 'Width'], sd: (_, r) => { const R = (1 + r * r) / (2 * r); return I(sCircle(R - r, 0, R), sCircle(-(R - r), 0, R)); }, grow: 1.6 },
  { id: 'drop', name: 'Drop', cat: 'Nature', poly: () => ring(160, (t) => [Math.sin(t) * Math.abs(Math.sin(t / 2)) ** 1.4, -Math.cos(t)]), grow: 1.6 },
  { id: 'cloud', name: 'Cloud', cat: 'Nature', sd: () => U(sCircle(-0.75, -0.15, 0.55), sCircle(0, 0.25, 0.75), sCircle(0.8, -0.05, 0.6), sBox(0, -0.4, 0.9, 0.3, 0.3)), grow: 1.35 },
  { id: 'moon', name: 'Crescent moon', cat: 'Nature', r: [0.55, 0.3, 0.85, 'Thickness'], sd: (_, r) => SUB(sCircle(0, 0, 1), sCircle(r, 0.15, 0.92)), grow: 1.8 },
  { id: 'tree', name: 'Pine tree', cat: 'Nature', poly: () => [[0, 1.2], [-0.55, 0.45], [-0.3, 0.45], [-0.8, -0.3], [-0.45, -0.3], [-1, -1], [-0.18, -1], [-0.18, -1.4], [0.18, -1.4], [0.18, -1], [1, -1], [0.45, -0.3], [0.8, -0.3], [0.3, 0.45], [0.55, 0.45]], grow: 1.8 },
  { id: 'mushroom', name: 'Mushroom', cat: 'Nature', sd: () => U(I(sEllipse(0, 0, 1.1, 0.85), sBox(0, 0.5, 1.2, 0.5)), sBox(0, -0.45, 0.32, 0.5, 0.15)), grow: 1.5 },
  // ── Animals
  { id: 'cat', name: 'Cat', cat: 'Animals', sd: () => U(sEllipse(0, -0.1, 1, 0.82), sPoly([[-0.95, 0.15], [-0.25, 0.6], [-0.85, 1.05]]), sPoly([[0.95, 0.15], [0.85, 1.05], [0.25, 0.6]])), grow: 1.5 },
  { id: 'bear', name: 'Bear', cat: 'Animals', sd: () => U(sCircle(0, -0.1, 0.9), sCircle(-0.68, 0.68, 0.33), sCircle(0.68, 0.68, 0.33)), grow: 1.55 },
  { id: 'bunny', name: 'Bunny', cat: 'Animals', sd: () => U(sCircle(0, -0.45, 0.75), sEllipse(-0.33, 0.55, 0.22, 0.65), sEllipse(0.33, 0.55, 0.22, 0.65)), grow: 1.7 },
  { id: 'fish', name: 'Fish', cat: 'Animals', sd: () => U(sEllipse(-0.2, 0, 0.95, 0.6), sPoly([[0.55, 0], [1.2, -0.55], [1.2, 0.55]])), grow: 1.4 },
  { id: 'paw', name: 'Paw', cat: 'Animals', sd: () => U(sEllipse(0, -0.35, 0.62, 0.52), sEllipse(-0.72, 0.25, 0.2, 0.27), sEllipse(-0.27, 0.62, 0.21, 0.28), sEllipse(0.27, 0.62, 0.21, 0.28), sEllipse(0.72, 0.25, 0.2, 0.27), sBox(0, 0.15, 0.7, 0.25, 0.2)), grow: 1.6 },
  // ── Objects
  { id: 'house', name: 'House', cat: 'Objects', r: [0.45, 0.2, 0.8, 'Roof height'], poly: (_, r) => [[-0.75, -1], [0.75, -1], [0.75, 1 - 2 * r], [1, 1 - 2 * r], [0, 1], [-1, 1 - 2 * r], [-0.75, 1 - 2 * r]], grow: 1.4 },
  { id: 'bone', name: 'Bone', cat: 'Objects', sd: () => U(sBox(0, 0, 1.2, 0.28), sCircle(-1.2, 0.3, 0.38), sCircle(-1.2, -0.3, 0.38), sCircle(1.2, 0.3, 0.38), sCircle(1.2, -0.3, 0.38)), grow: 1.3 },
  { id: 'pick', name: 'Guitar pick', cat: 'Objects', sd: () => U(I(I(sCircle(-0.6, 0, 1.55), sCircle(0.6, 0, 1.55)), sCircle(0, -2.2, 3.2)), sCircle(0, 0.32, 0.95)), grow: 1.5 },
  { id: 'tshirt', name: 'T-shirt', cat: 'Objects', poly: () => [[-0.6, -1], [0.6, -1], [0.6, 0.3], [0.85, 0.05], [1.15, 0.45], [0.55, 1], [0.25, 1], ...Array.from({ length: 15 }, (_, i) => { const t = ((i + 1) * Math.PI) / 16; return [0.25 * Math.cos(t), 1 - 0.25 * Math.sin(t)] as P; }), [-0.25, 1], [-0.55, 1], [-1.15, 0.45], [-0.85, 0.05], [-0.6, 0.3]], grow: 1.4 },
  { id: 'crown', name: 'Crown', cat: 'Objects', n: [3, 2, 7, 'Points'], poly: (n) => { const pts: P[] = [[-1, -0.7], [1, -0.7]]; for (let i = n; i >= 0; i--) { const x = -1 + (2 * i) / n; pts.push([x, 0.8]); if (i > 0) pts.push([x - 1 / n, 0.05]); } return pts; }, grow: 1.35 },
  { id: 'gem', name: 'Gem', cat: 'Objects', poly: () => [[0, -1], [1, 0.35], [0.6, 0.8], [-0.6, 0.8], [-1, 0.35]], grow: 1.6 },
  { id: 'bell', name: 'Bell', cat: 'Objects', sd: () => U(sCircle(0, 0.25, 0.65), sPoly([[-0.62, 0.15], [-0.95, -0.7], [0.95, -0.7], [0.62, 0.15]]), sBox(0, -0.75, 1.05, 0.12, 0.1), sCircle(0, -0.95, 0.2)), grow: 1.5 },
  { id: 'bulb', name: 'Light bulb', cat: 'Objects', sd: () => U(sCircle(0, 0.25, 0.85), sPoly([[-0.6, -0.3], [-0.38, -0.8], [0.38, -0.8], [0.6, -0.3]]), sBox(0, -1, 0.36, 0.25, 0.08)), grow: 1.5 },
  { id: 'bottle', name: 'Bottle', cat: 'Objects', sd: () => U(sBox(0, -0.35, 0.55, 0.85, 0.18), sPoly([[-0.55, 0.3], [0.55, 0.3], [0.2, 0.75], [-0.2, 0.75]]), sBox(0, 0.95, 0.2, 0.3, 0.04)), grow: 1.6 },
  { id: 'mug', name: 'Mug', cat: 'Objects', sd: () => U(sBox(-0.2, 0, 0.75, 0.85, 0.12), SUB(sCircle(0.6, 0.05, 0.5), sCircle(0.6, 0.05, 0.28))), grow: 1.4 },
  // ── Symbols
  { id: 'plus', name: 'Plus', cat: 'Symbols', r: [0.36, 0.15, 0.7, 'Arm width'], poly: (_, r) => [[-r, -1], [r, -1], [r, -r], [1, -r], [1, r], [r, r], [r, 1], [-r, 1], [-r, r], [-1, r], [-1, -r], [-r, -r]], grow: 1.6 },
  { id: 'arrow', name: 'Arrow', cat: 'Symbols', r: [0.4, 0.15, 0.8, 'Shaft width'], poly: (_, r) => [[-1, -r / 2], [0.2, -r / 2], [0.2, -0.8], [1, 0], [0.2, 0.8], [0.2, r / 2], [-1, r / 2]], grow: 1.35 },
  { id: 'chevron', name: 'Chevron', cat: 'Symbols', r: [0.45, 0.2, 0.8, 'Thickness'], poly: (_, r) => [[-1, -1], [0, 1 - 2 * r], [1, -1], [1, -1 + 2 * r], [0, 1], [-1, -1 + 2 * r]], grow: 1.6 },
  { id: 'bolt', name: 'Lightning', cat: 'Symbols', poly: () => [[0.15, 1], [-0.6, -0.1], [-0.05, -0.1], [-0.3, -1], [0.6, 0.2], [0.05, 0.2], [0.4, 1]], grow: 1.9 },
  { id: 'puzzle', name: 'Puzzle piece', cat: 'Symbols', sd: () => SUB(U(sBox(0, 0, 0.75, 0.75, 0.05), sCircle(0, 0.95, 0.27), sCircle(0.95, 0, 0.27)), U(sCircle(-0.75, 0, 0.27), sCircle(0, -0.75, 0.27))), grow: 1.4 },
  { id: 'infinity', name: 'Twin circles', cat: 'Symbols', sd: () => U(sCircle(-0.55, 0, 0.55), sCircle(0.55, 0, 0.55)), grow: 1.4 },
  // ── Holidays
  { id: 'ghost', name: 'Ghost', cat: 'Holidays', n: [3, 2, 6, 'Hem waves'], sd: (n) => SUB(U(sCircle(0, 0.25, 0.75), sBox(0, -0.35, 0.75, 0.6)), U(...Array.from({ length: n }, (_, i) => sCircle(-0.75 + ((2 * i + 1) * 0.75) / n, -0.98, 0.75 / n / 1.6)))), grow: 1.5 },
  { id: 'pumpkin', name: 'Pumpkin', cat: 'Holidays', n: [5, 3, 9, 'Lobes'], sd: (n) => U(sPoly(polar((t) => 0.85 * (1 - 0.08 * Math.abs(Math.sin((t * n) / 2))), n * 40).map(([x, y]) => [x * 1.2, y] as P)), sBox(0, 0.85, 0.12, 0.25, 0.05)), grow: 1.4 },
  { id: 'bauble', name: 'Bauble', cat: 'Holidays', sd: () => U(sCircle(0, -0.15, 0.9), sBox(0, 0.85, 0.3, 0.18, 0.05)), grow: 1.5 },
  { id: 'snowman', name: 'Snowman', cat: 'Holidays', sd: () => U(sCircle(0, -0.45, 0.65), sCircle(0, 0.55, 0.45)), grow: 1.7 },
  { id: 'stocking', name: 'Stocking', cat: 'Holidays', sd: () => U(sBox(-0.15, 0.35, 0.45, 0.65, 0.05), sEllipse(0.1, -0.45, 0.7, 0.42)), grow: 1.5 },
];
export const KEY_SHAPE_CATS = [...new Set(KEY_SHAPES.map((s) => s.cat))];
export const keyShape = (id: string) => KEY_SHAPES.find((s) => s.id === id);

/** Trace a signed-distance shape to its outer outline (counter-clockwise). */
function traceSd(sd: Sd): P[] {
  const loops = levelLoops((x, y) => -sd(x, y), { u0: -2.5, u1: 2.5, v0: -2.5, v1: 2.5, res: 80, iso: 0, tol: 1e-4 });
  let best: P[] = [], ba = 0;
  for (const lp of loops) { const a = Math.abs(polyArea(lp)); if (a > ba) { ba = a; best = lp as P[]; } }
  return simplify(best, 0.004);
}
/** Douglas–Peucker on a closed outline (tolerance in unit-box units): keeps the traced shape light for CAD. */
function simplify(p: P[], tol: number): P[] {
  if (p.length < 8) return p;
  const keep = new Uint8Array(p.length); keep[0] = 1; let far = 0, fd = 0; for (let i = 1; i < p.length; i++) { const d = Math.hypot(p[i][0] - p[0][0], p[i][1] - p[0][1]); if (d > fd) { fd = d; far = i; } } keep[far] = 1;
  const rec = (a: number, b: number) => { let m = -1, md = tol; const [ax, ay] = p[a], bx = p[b % p.length][0] - ax, by = p[b % p.length][1] - ay, l = Math.hypot(bx, by) || 1; for (let i = a + 1; i < b; i++) { const d = Math.abs((p[i][0] - ax) * by - (p[i][1] - ay) * bx) / l; if (d > md) { md = d; m = i; } } if (m >= 0) { keep[m] = 1; rec(a, m); rec(m, b); } };
  rec(0, far); rec(far, p.length);
  return p.filter((_, i) => keep[i]);
}

const cache = new Map<string, number[]>(), aspects = new Map<string, number>();
/** Picture-like shapes keep their proportions when sized automatically; plain plates stretch to the artwork. */
export const keepsAspect = (id: string) => { const c = keyShape(id)?.cat; return !!c && c !== 'Basic' && c !== 'Badges & tags' && id !== 'parallelogram' && id !== 'trapezoid'; };
/** Width / height of the shape's outline as drawn (after rotation). */
export const shapeAspect = (id: string, n?: number, r?: number, rot = 0) => { shapeOutline(id, n, r, rot); return aspects.get(`${id}|${Math.round(n ?? keyShape(id)?.n?.[0] ?? 0)}|${r ?? keyShape(id)?.r?.[0] ?? 0}|${rot}`) ?? 1; };
/** The shape's outline, rotated, normalised to the box [-1, 1]² (flat x,y pairs, counter-clockwise); null for the primitives. */
export function shapeOutline(id: string, n?: number, r?: number, rot = 0): number[] | null {
  const s = keyShape(id); if (!s || (!s.poly && !s.sd)) return null;
  const nn = Math.round(n ?? s.n?.[0] ?? 0), rr = r ?? s.r?.[0] ?? 0, key = `${id}|${nn}|${rr}|${rot}`;
  const hit = cache.get(key); if (hit) return hit;
  let pts = s.poly ? s.poly(nn, rr) : traceSd(s.sd!(nn, rr));
  if (polyArea(pts) < 0) pts = pts.slice().reverse();
  const c = Math.cos((rot * Math.PI) / 180), si = Math.sin((rot * Math.PI) / 180);
  pts = pts.map(([x, y]) => [x * c - y * si, x * si + y * c]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const out = pts.flatMap(([x, y]) => [(2 * (x - x0)) / (x1 - x0) - 1, (2 * (y - y0)) / (y1 - y0) - 1]);
  if (cache.size > 200) { cache.clear(); aspects.clear(); }
  cache.set(key, out); aspects.set(key, (x1 - x0) / (y1 - y0));
  return out;
}
