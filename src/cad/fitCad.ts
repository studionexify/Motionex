// Lamp connector pair (male plug + female socket) as exact B-rep, from the fit parameters. Both parts are modelled in print
// orientation (flange / floor on the bed, +Z up); `assemble` puts the plug into the socket (or lifts it for the exploded view).
//   collar   plain plug in a bore, radial gap = clearance
//   press    plug in a bore 0.1 mm tighter than the plug, 30° lead-in on the plug tip
//   bayonet  N radial pins on the plug; the socket has an entry slot and a circumferential lock slot of `turn` degrees per pin
//   thread   one-start helical ridge (pitch), the socket bore is the same ridge offset by the clearance
import type { Kernel } from './kernel';

export type FitType = 'collar' | 'bayonet' | 'thread' | 'press';
export interface FitParams {
  type: FitType;
  /** Plug diameter, mm (the spec's Fit Ø / Ø). */
  dia: number;
  /** Plug length = socket depth, mm. */
  height: number;
  /** Radial gap between plug and bore, mm. */
  clearance: number;
  pins: number;
  /** How far a pin stands out of the plug, mm. */
  projection: number;
  /** Locking turn, degrees. */
  turn: number;
  /** Thread pitch, mm per turn. */
  pitch: number;
}
export const FIT_DEFAULT: FitParams = { type: 'bayonet', dia: 80, height: 16, clearance: 0.4, pins: 4, projection: 4, turn: 22, pitch: 5 };
export const FIT_RANGE = {
  dia: [40, 120], height: [8, 30], clearance: [0.1, 0.8], pins: [2, 8], projection: [2, 8], turn: [10, 45], pitch: [3, 10],
} as const;

const FLANGE = 3, WALL = 4, RIM = 8, PIN_W = 4, PIN_H = 3, INTERFERENCE = 0.1;
/** Pin centre below the socket's top face (= above the plug's flange). */
export const pinDepth = (p: FitParams) => Math.max(PIN_H + 1, p.height * 0.6);
export const clampFit = (p: FitParams): FitParams => {
  const c = (v: number, [a, b]: readonly [number, number]) => Math.min(b, Math.max(a, v));
  return { ...p, dia: c(p.dia, FIT_RANGE.dia), height: c(p.height, FIT_RANGE.height), clearance: c(p.clearance, FIT_RANGE.clearance), pins: Math.round(c(p.pins, FIT_RANGE.pins)), projection: c(p.projection, FIT_RANGE.projection), turn: c(p.turn, FIT_RANGE.turn), pitch: c(p.pitch, FIT_RANGE.pitch) };
};

/** Cross-section of a one-start thread: a core circle with one trapezoidal ridge, as a closed outline of `n` points. Twisting it by 360 * height / pitch degrees gives the helix. */
function cam(core: number, major: number, n = 48): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, t = Math.abs(((a / (Math.PI * 2) + 0.5) % 1) - 0.5) * 2;   // 0 at the ridge centre … 1 opposite
    const k = Math.min(1, Math.max(0, (0.5 - t) / 0.25));                                         // flat top, sloped flanks
    const r = core + (major - core) * k * k * (3 - 2 * k);
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}
const polygon = (K: Kernel, pts: [number, number][]) => { let d = K.draw(pts[0]); for (let i = 1; i < pts.length; i++) d = d.lineTo(pts[i]); return d.close(); };
const THREAD_DEPTH = (p: FitParams) => Math.min(2.2, p.pitch * 0.4);

/** The plug: flange z 0…3, plug z 3…3+height. */
// shortcut: shapes are typed loosely (replicad's union types), the geometry is checked by tests/cad/fit.test.ts
/* eslint-disable @typescript-eslint/no-explicit-any */
export function plug(K: Kernel, p: FitParams): any {
  const R = p.dia / 2;
  let body = (K.drawCircle(R + RIM).sketchOnPlane('XY') as any).extrude(FLANGE);
  if (p.type === 'thread') {
    const core = R - THREAD_DEPTH(p), turns = p.height / p.pitch;
    const t = (polygon(K, cam(core, R)).sketchOnPlane('XY', FLANGE) as any).extrude(p.height, { twistAngle: turns * 360 });
    return body.fuse(t);
  }
  let stem = (K.drawCircle(R).sketchOnPlane('XY', FLANGE) as any).extrude(p.height);
  if (p.type === 'press') stem = stem.chamfer(1.2, (e: any) => e.inPlane('XY', FLANGE + p.height));   // lead-in on the tip edge
  body = body.fuse(stem);
  if (p.type === 'bayonet') {
    for (let k = 0; k < p.pins; k++) {
      const pin = K.makeBaseBox(p.projection + 1, PIN_W, PIN_H).translate([R - 1 + (p.projection + 1) / 2, 0, FLANGE + pinDepth(p) - PIN_H / 2]).rotate((360 / p.pins) * k, [0, 0, 0], [0, 0, 1]);
      body = body.fuse(pin);
    }
  }
  return body;
}

/** The socket: floor z 0…3, bore z 3…3+height, open at the top. */
export function socket(K: Kernel, p: FitParams): any {
  const R = p.dia / 2, c = p.clearance;
  const bore = p.type === 'press' ? R - INTERFERENCE : R + c;
  const out = R + c + WALL + (p.type === 'bayonet' ? p.projection : 0) + (p.type === 'thread' ? THREAD_DEPTH(p) : 0);
  const top = FLANGE + p.height;
  if (p.type === 'thread') {
    // the wall is one twisted extrusion of (outer circle minus the plug's ridge profile, grown by the clearance), made in the plug's frame so the phases match, then flipped into place; no boolean on helical faces
    const core = R - THREAD_DEPTH(p), turns = p.height / p.pitch;
    const ring = K.drawCircle(out).cut(polygon(K, cam(core + c, R + c)));
    const wall = (ring.sketchOnPlane('XY', FLANGE) as any).extrude(p.height, { twistAngle: turns * 360 });
    return (K.drawCircle(out).sketchOnPlane('XY') as any).extrude(FLANGE).fuse(flipInto(wall, p));
  }
  let body = (K.drawCircle(out).sketchOnPlane('XY') as any).extrude(top);
  body = body.cut((K.drawCircle(bore).sketchOnPlane('XY', FLANGE) as any).extrude(p.height + 1));
  if (p.type === 'bayonet') {
    const d = pinDepth(p), zc = top - d, rIn = R + c - 0.5, rOut = R + c + p.projection + c, w = PIN_W + 2 * c, h = PIN_H + 2 * c;
    const half = (Math.atan((PIN_W / 2 + c) / (R + c)) * 180) / Math.PI;   // the pin has width: the slot runs on until its trailing edge clears the end stop
    for (let k = 0; k < p.pins; k++) {
      const entry = K.makeBaseBox(rOut - rIn, w, top - (zc - h / 2) + 1).translate([(rIn + rOut) / 2, 0, zc - h / 2]);
      const lock = (K.draw([rIn, zc - h / 2]).lineTo([rOut, zc - h / 2]).lineTo([rOut, zc + h / 2]).lineTo([rIn, zc + h / 2]).close().sketchOnPlane('XZ') as any).revolve([0, 0, 1], { angle: p.turn + half });
      body = body.cut(entry.fuse(lock).rotate((360 / p.pins) * k, [0, 0, 0], [0, 0, 1]));
    }
  }
  return body;
}
// The plug is built pointing up (flange below). Assembled it is flipped about X: this maps a plug-frame shape into the socket frame.
const flipInto = (s: any, p: FitParams) => s.clone().rotate(180, [0, 0, 0], [1, 0, 0]).translate([0, 0, 2 * FLANGE + p.height]);

/** Plug placed in (lift = 0) or above (lift > 0, exploded) the socket. Flange underside lands on the socket's top face. */
export function assemble(K: Kernel, plugShape: any, p: FitParams, lift = 0, turned = true) {
  const s = flipInto(plugShape, p).translate([0, 0, lift]);
  return p.type === 'bayonet' && turned ? s.rotate(p.turn, [0, 0, 0], [0, 0, 1]) : s;
}
export function fitPair(K: Kernel, params: FitParams) {
  const p = clampFit(params);
  return { params: p, plug: plug(K, p), socket: socket(K, p) };
}

// ── what the page asks of the kernel worker ──
import { tessellate } from './coasterMesh';
import type { ExportSolid } from '../workbench/meshbuild';
/** The pair laid out for the view or a file: plug and socket side by side (print layout), assembled, or exploded. */
export type FitLayout = 'print' | 'assembled' | 'exploded';
export function fitShapes(K: Kernel, params: FitParams, layout: FitLayout): { name: string; shape: any }[] {
  const { params: p, plug: pl, socket: so } = fitPair(K, params);
  if (layout === 'print') return [{ name: 'socket', shape: so }, { name: 'plug', shape: pl.clone().translate([p.dia + 2 * RIM + 12, 0, 0]) }];
  return [{ name: 'socket', shape: so }, { name: 'plug', shape: assemble(K, pl, p, layout === 'exploded' ? p.height + 22 : 0) }];
}
export function fitMeshes(K: Kernel, params: FitParams, layout: FitLayout) {
  return fitShapes(K, params, layout).map(({ name, shape }) => { const t = tessellate(shape, 'view'); return { name, pos: t.pos, normal: t.normal, idx: t.idx }; });
}
export async function fitStep(K: Kernel, params: FitParams): Promise<Uint8Array> {
  const blob = (K as any).exportSTEP(fitShapes(K, params, 'print').map((s) => ({ shape: s.shape, name: s.name })));
  return new Uint8Array(await blob.arrayBuffer());
}
export function fitSolids(K: Kernel, params: FitParams): ExportSolid[] {
  return fitShapes(K, params, 'print').map(({ name, shape }) => {
    const t = tessellate(shape, 'export', 'fast'), soup = new Float32Array(t.idx.length * 3);
    for (let k = 0; k < t.idx.length; k++) { const v = t.idx[k] * 3; soup[k * 3] = t.pos[v]; soup[k * 3 + 1] = t.pos[v + 1]; soup[k * 3 + 2] = t.pos[v + 2]; }
    return { name, part: name, soup };
  });
}
