// The table-shade stand as an exact CAD solid, in print orientation (deck on z = 0 … feet at the top), built in the kernel.
// The same parameters as stand.ts, but every part is modelled the way it is drawn in CAD:
//  • deck: one revolved profile (spigot, 45° seat cone, flange) with the holder bore
//  • hub and spokes: a revolved ring and rectangular prisms
//  • legs: lofts through true circle or rectangle sections (a straight leg is a single ruled loft = an exact oblique cone or prism)
//  • pedestal: a revolved wall (cone, drum or hourglass), pointed windows cut as planar rhombi, castle feet as revolved sectors
//  • ballast: revolved channels with 45° roofs, cut from the deck
import type { Design } from '../workbench/design';
import { holderById } from '../plugins/lumonex/catalog';
import { BALLAST_DEPTH, standType } from '../workbench/stand';
import { fittingOf, holeDia, isStandPart, minInner, seatLand, STAND_SPIGOT } from '../workbench/fitting';
import { loopWire, type Loop, type P2 } from './curves';
import type { Kernel } from './kernel';
import { progress } from './progress';

type Shape = ReturnType<Kernel['makeBaseBox']>;
const TAU = Math.PI * 2, rad = (d: number) => (d * Math.PI) / 180, lerp = (a: number, b: number, t: number) => a + (b - a) * t, clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export interface StandReport { ms: number; parts: number; warnings: string[] }

const circleAt = (cx: number, cy: number, r: number): Loop => ({ start: [cx + r, cy], segs: [{ k: 'A', mid: [cx, cy + r], to: [cx - r, cy] }, { k: 'A', mid: [cx, cy - r], to: [cx + r, cy] }] });
const polyLoop = (pts: P2[]): Loop => ({ start: pts[0], segs: pts.map((_, i) => ({ k: 'L', to: pts[(i + 1) % pts.length] }) as Loop['segs'][number]) });

/** The stand, or null when the design has none. */
export function buildStandCad(K: Kernel, d: Design): { solid: Shape; report: StandReport } | null {
  const t0 = performance.now(), f = fittingOf(d), type = standType(f.stand);
  if (!isStandPart(d) || d.family !== 'shade' || type.id === 'none') return null;
  const warnings: string[] = [];
  const hs = STAND_SPIGOT;
  const Rs = Math.max(12, Math.min(minInner(d, 0), minInner(d, hs / 2), minInner(d, hs)) - 0.3);
  const step = clamp(d.wall + 1.5, 2.5, 6), Rf = Rs + step, zc1 = hs + step, deck0 = zc1 + 2;
  const build = f.build ?? 'standard', light = build === 'light', heavy = build === 'heavy';
  const ballast = heavy && !!f.ballast, bd = ballast ? clamp(f.ballastDepth ?? BALLAST_DEPTH.def, BALLAST_DEPTH.min, BALLAST_DEPTH.max) : 0;
  const clear = clamp(f.standHeight, 20, 400), H = deck0 + bd + clear, L = H - zc1;
  const size = clamp(f.legSize * (light ? 0.85 : heavy ? 1.35 : 1), 5, 54), N = Math.round(clamp(f.legs || type.legs, 3, 12)), splay = clamp(f.splay, 0, 35);
  const seat = f.seat !== 'none', holeR = seat ? holeDia(f) / 2 : 0, hubR = holeR + seatLand(f) + 2;
  const deck = deck0 + bd, T = Math.min(deck, clamp(f.thickness, 1.2, 8));
  const leg = type.leg, wall = light ? 1.8 : Math.max(2.4, size * (heavy ? 0.36 : 0.22));
  const halfTop = leg ? (size * leg.d0) / 2 : wall / 2;
  const Rc0 = Math.sqrt(Math.max(0, Rf * Rf - halfTop * halfTop)) - halfTop - 0.2;
  let rimIn = Math.min(Rs - 8, Rc0 - halfTop - 0.5);
  const solid = heavy || rimIn < hubR + 4;
  if (solid) rimIn = seat ? holeR : Math.max(0, rimIn);
  const holderDef = holderById(f.holder);
  const bore = solid && seat ? (f.seat === 'ring' ? Math.max(holeR, holderDef.body / 2 + 1) : 12) : 0;
  const parts: Shape[] = [];
  const revolve = (pts: [number, number][], angle = 360, rot = 0): Shape => {
    let s = (K as any).revolution(K.makePolygon(pts.map(([r, z]) => [r, 0, z] as [number, number, number])), [0, 0, 0], [0, 0, 1], angle) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
    if (rot) s = (s as any).rotate(rot, [0, 0, 0], [0, 0, 1]) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
    return s;
  };
  const prism = (pts: P2[], z0: number, h: number): Shape => K.basicFaceExtrusion(K.makePolygon(pts.map(([x, y]) => [x, y, z0] as [number, number, number])), new K.Vector([0, 0, h])) as Shape;
  const ring = (ri: number, ro: number, z0: number, z1: number) => revolve(ri > 0.05 ? [[ri, z0], [ro, z0], [ro, z1], [ri, z1]] : [[0, z0], [ro, z0], [ro, z1], [0, z1]]);

  // deck: spigot (inside the shade), the 45° cone that centres the shade's bottom edge, then the flange
  const inUp = bore || rimIn;
  let profile: [number, number][] = [[rimIn, 0], [Rs, 0], [Rs, hs], [Rf, zc1], [Rf, deck], [inUp, deck]];
  if (bore && T < deck) profile.push([inUp, T], [rimIn, T]);
  // pedestal: the wall is part of the same revolved profile as the deck (no coincident faces, one clean solid)
  let ped: { zf: number; zm: number; rAt: (z: number) => number; rEnd: number; nf: number; zs: number[] } | null = null;
  if (!leg) {
    const fh = Math.min(14, clear * 0.3), zf = H - fh, Lb = zf - zc1, zm = zc1 + Lb / 2;
    const tanC = Math.tan(rad(Math.max(4, splay))), waist = Rf - Math.min(0.35 * Rf, Math.tan(rad(28)) * (Lb / 2));
    const rAt = (z: number) => type.pedestal === 'cone' ? Rf + (z - zc1) * tanC : type.pedestal === 'hourglass' ? (z <= zm ? lerp(Rf, waist, (z - zc1) / (Lb / 2)) : lerp(waist, Rf, (z - zm) / (Lb / 2))) : Rf;
    const zs = type.pedestal === 'hourglass' ? [zc1, zm, zf] : [zc1, zf];
    ped = { zf, zm, rAt, rEnd: rAt(zf), nf: Math.max(3, Math.min(8, Math.round(clamp(f.legs || type.legs, 3, 12)))), zs };
    const outerUp: [number, number][] = zs.slice(1).map((z) => [rAt(z), z]);
    const innerDown: [number, number][] = [...zs.filter((z) => z > deck)].reverse().map((z) => [rAt(z) - wall, z]);
    profile = [[rimIn, 0], [Rs, 0], [Rs, hs], [Rf, zc1], ...outerUp, [rAt(zf) - wall, zf], ...innerDown.slice(1), [rAt(deck) - wall, deck], [inUp, deck]];
    if (bore && T < deck) profile.push([inUp, T], [rimIn, T]);
  }
  (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`profile ${JSON.stringify(profile.map((q) => q.map((v) => +v.toFixed(2))))} deck ${deck} T ${T} rimIn ${rimIn} bore ${bore}`);
  parts.push(revolve(profile.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-9)));
  if (seat && !solid) {
    parts.push(ring(holeR, hubR, 0, T));
    const ns = light ? 3 : Math.max(3, Math.min(6, leg ? N : 4)), r0 = hubR - 1.5, r1 = rimIn + 1.5, hw = light ? 3 : 4;
    for (let i = 0; i < ns; i++) {
      const a = (i / ns) * TAU + Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
      parts.push(prism([[r0 * c + hw * s, r0 * s - hw * c], [r1 * c + hw * s, r1 * s - hw * c], [r1 * c - hw * s, r1 * s + hw * c], [r0 * c - hw * s, r0 * s + hw * c]], 0, T));
    }
  }

  const voids: Shape[] = [];
  if (leg) {
    const tanS = Math.tan(rad(splay));
    const off = (u: number) => leg.curve === 'sabre' ? L * tanS * u * u : leg.curve === 'cabriole' ? L * tanS * (0.6 * Math.sin(Math.PI * u) + 0.3 * u) : L * tanS * u;
    const twist = leg.curve === 'twist' ? Math.min(Math.PI / 3, (0.5 * L) / Math.max(20, Rc0)) : 0;
    const K2 = leg.curve === 'line' ? 1 : 14, ht = Math.max(1.6, size * 0.18);
    const section = (i: number, u: number, shrink = 0, scale = 1, about?: P2): Loop => {
      const a = (i / N) * TAU + Math.PI / 2 + twist * u, c = Math.cos(a), s = Math.sin(a), rc = Rc0 + off(u), h = (size * lerp(leg.d0, leg.d1, u)) / 2 - shrink;
      let cx = rc * c, cy = rc * s;
      if (leg.shape === 'round') { if (about) { cx = about[0] + (cx - about[0]) * scale; cy = about[1] + (cy - about[1]) * scale; } return circleAt(cx, cy, h * scale); }
      const t = (leg.shape === 'blade' ? ht : (size * lerp(leg.d0, leg.d1, u)) / 2) - shrink;
      const pts = ([[-h, -t], [h, -t], [h, t], [-h, t]] as P2[]).map(([x, y]) => { let px = cx + x * c - y * s, py = cy + x * s + y * c; if (about) { px = about[0] + (px - about[0]) * scale; py = about[1] + (py - about[1]) * scale; } return [px, py] as P2; });
      return polyLoop(pts);
    };
    const zAt = (u: number) => zc1 + L * u;
    const loftSections = (secs: { lp: Loop; z: number }[]) => K.loft(secs.map((q) => loopWire(K, q.lp, q.z)), { ruled: leg.curve === 'line' || secs.length === 2 }) as Shape;
    for (let i = 0; i < N; i++) {
      const secs = Array.from({ length: K2 + 1 }, (_, k) => ({ lp: section(i, k / K2), z: zAt(k / K2) }));
      parts.push(loftSections(secs));
      if (light) { // hollow leg: a 2.4 mm wall; the void runs from the deck down as far as the leg is thick enough, and opens at the foot when it all the way
        const LW = 2.4, thick = (u: number) => { const h = (size * lerp(leg.d0, leg.d1, u)) / 2 - LW, t = leg.shape === 'round' ? h : (leg.shape === 'blade' ? ht : (size * lerp(leg.d0, leg.d1, u)) / 2) - LW; return h > 1.2 && t > 1.2; };
        let last = -1; for (let k = 0; k <= K2; k++) { if (thick(k / K2)) last = k; else break; }
        if (last >= 1) voids.push(loftSections(Array.from({ length: last + 1 }, (_, k) => ({ lp: section(i, k / K2, LW), z: zAt(k / K2) }))));
      }
      if (heavy) { // foot pad flaring at 45°
        const padH = Math.min(8, clear * 0.12), up = clamp((H - padH - zc1) / L, 0, 1), o0 = section(i, up), top = section(i, 1);
        const cen = (lp: Loop): P2 => leg.shape === 'round' ? [(lp.start[0] + lp.segs[0].to[0]) / 2, (lp.start[1] + lp.segs[0].to[1]) / 2] : [lp.segs.reduce((a, g) => a + g.to[0], 0) / lp.segs.length, lp.segs.reduce((a, g) => a + g.to[1], 0) / lp.segs.length];
        const a0 = cen(o0), c1 = cen(top), shift = Math.hypot(c1[0] - a0[0], c1[1] - a0[1]) / padH, h1 = (size * leg.d1) / 2, g = (h1 + padH * Math.max(0, 0.9 - shift)) / h1;
        parts.push(K.loft([loopWire(K, o0, H - padH), loopWire(K, section(i, 1, 0, g, c1), H)], { ruled: true }) as Shape);
        void top;
      }
    }
  } else {
    // pedestal windows and castle feet (the wall itself is in the deck's profile)
    const { zf, zm, rAt, rEnd, nf, zs } = ped!;
    void zm;
    if (light) {
      const nw = 2 * nf, zA = deck + 4, zB = zf - 6, hb = zB - zA, waist = Math.min(...zs.map(rAt)), Rmx = Math.max(Rf, rAt(zA), rAt(zB), waist), wm = Math.min((TAU / nw) * 0.36, (0.8 * (hb / 2)) / Rmx);
      if (hb > 20 && wm * Math.min(Rf, waist) >= 4) {
        const zmid = (zA + zB) / 2, rmid = rAt(zmid), w = rmid * Math.sin(wm), Rout = Math.max(...zs.map(rAt)) + 2, Rin = Math.min(...zs.map((z) => rAt(z) - wall)) - 2;
        const tools: Shape[] = [];
        for (let j = 0; j < nw; j++) {
          const phi = ((j + 0.5) / nw) * TAU;
          const face = K.makePolygon([[0, 0, zA], [0, w, zmid], [0, 0, zB], [0, -w, zmid]] as [number, number, number][]);
          const slab = K.basicFaceExtrusion(face, new K.Vector([Rout - Rin, 0, 0]));
          tools.push((slab as any).translate(Rin, 0, 0).rotate((phi * 180) / Math.PI, [0, 0, 0], [0, 0, 1]) as Shape);   // eslint-disable-line @typescript-eslint/no-explicit-any
        }
        voids.push(...tools);   // windows are voids of the wall
      }
    }
    const arc = (TAU / nf) * 0.6, ri = rEnd - wall;
    for (let i = 0; i < nf; i++) parts.push(revolve([[ri, zf], [rEnd, zf], [rEnd, H], [ri, H]], (arc * 180) / Math.PI, (((i / nf) * TAU - arc / 2) * 180) / Math.PI));
  }
  // ballast channels: 10 mm wide in the deck, 1.6 mm floor, each closed by a 45° roof and a 1.6 mm lid
  if (ballast) {
    const a = (bore || (seat ? holeR + seatLand(f) : 6)) + 2.4, b = Math.min(Rs - 2.4, leg ? Rc0 - halfTop - 2 : Rf - wall - 2);
    const pz0 = 1.6, cw = 10, top = deck - 1.6, zr = top - cw / 2, n = Math.floor((b - a + 2.4) / (cw + 2.4));
    for (let k = 0; k < n; k++) {
      const ri = a + k * (cw + 2.4), ro = ri + cw, rm = (ri + ro) / 2;
      voids.push(revolve([[ri, pz0], [ro, pz0], [ro, zr], [rm + 0.05, top], [rm - 0.05, top], [ri, zr]]));
    }
  }
  (globalThis as { __cadLog?: (m: string) => void }).__cadLog?.(`parts ${parts.map((q) => K.measureVolume(q).toFixed(0)).join(',')} voids ${voids.map((q) => K.measureVolume(q).toFixed(0)).join(',')}`);
  // assemble: fuse everything into one solid, then cut the voids
  let body: Shape = parts[0];
  const rest = parts.slice(1);
  let doneParts = 0;
  for (const part of rest) { progress('Assembling the stand', doneParts++ / Math.max(1, rest.length)); body = body.fuse(part as never) as Shape; }   // one at a time: parts overlap each other, which a compound argument may not
  if (voids.length) body = body.cut(K.makeCompound(voids) as never) as Shape;
  const sol = (body as any).solids as Shape[] | undefined;   // eslint-disable-line @typescript-eslint/no-explicit-any
  return { solid: sol && sol.length === 1 ? sol[0] : body, report: { ms: performance.now() - t0, parts: parts.length, warnings } };
}
