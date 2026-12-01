// Freeform relief: a height field z(x, y) sampled on a grid becomes one B-spline surface (approximated within `tol`), and the
// solid under it (a prism of that face) is intersected with the exact plate outline. Used for smooth patterns, which have no
// outline of plateaus to trace.
import { fitSurface, knotsToMult } from '../io/bspline';
import type { Kernel } from './kernel';

type Shape = ReturnType<Kernel['makeBaseBox']>;
export interface HeightGrid { x0: number; y0: number; nx: number; ny: number; dx: number; dy: number; z: Float32Array /* row-major, y fastest: z[i * ny + j] */ }

/** The solid under the surface through the grid's points (bicubic, interpolating), over the grid's rectangle: reaches below zBottom, so intersect it with a prism that starts at zBottom. */
export function heightSolid(K: Kernel, g: HeightGrid, zBottom: number, _tol?: number): Shape {
  void _tol;
  const oc = (K as any).getOC();   // eslint-disable-line @typescript-eslint/no-explicit-any
  const pts = new Float64Array(g.nx * g.ny * 3);
  for (let i = 0; i < g.nx; i++) for (let j = 0; j < g.ny; j++) pts.set([g.x0 + i * g.dx, g.y0 + j * g.dy, g.z[i * g.ny + j]], (i * g.ny + j) * 3);
  const s = fitSurface(pts, g.nx, g.ny);   // my own interpolation: the kernel's approximation routine takes minutes on a grid this size
  const poles = new oc.NCollection_Array2_gp_Pnt(1, s.nu, 1, s.nv);
  for (let i = 0; i < s.nu; i++) for (let j = 0; j < s.nv; j++) { const k = (i * s.nv + j) * 3; poles.SetValue(i + 1, j + 1, new oc.gp_Pnt(s.ctrl[k], s.ctrl[k + 1], s.ctrl[k + 2])); }
  const knots = (kn: number[]) => { const m = knotsToMult(kn), a = new oc.NCollection_Array1_double(1, m.knots.length), b = new oc.NCollection_Array1_int(1, m.knots.length); m.knots.forEach((v, q) => { a.SetValue(q + 1, v); b.SetValue(q + 1, m.mults[q]); }); return { a, b }; };
  const U = knots(s.ku), V = knots(s.kv);
  const surf = new oc.Geom_BSplineSurface(poles, U.a, V.a, U.b, V.b, s.du, s.dv, false, false);
  const face = new oc.BRepBuilderAPI_MakeFace(surf, 1e-6).Face();
  let zMax = -Infinity; for (let i = 0; i < g.z.length; i++) if (g.z[i] > zMax) zMax = g.z[i];
  // A prism of a curved face has a curved bottom (the face itself, moved down). It is made deep enough to lie wholly below zBottom, so the
  // flat base comes from the solid it is intersected with (the plate outline starting at zBottom).
  const prism = new oc.BRepPrimAPI_MakePrism(face, new oc.gp_Vec(0, 0, -(zMax - Math.min(zBottom, 0) + 2)), false, true);
  if (!prism.IsDone()) throw new Error('the height solid could not be built');
  return (K as any).cast(prism.Shape()) as Shape;   // eslint-disable-line @typescript-eslint/no-explicit-any
}
