// STEP (ISO 10303-21, AP214 automotive design) writer for the Modeller's B-rep solids: planes and
// B-spline surfaces, straight and B-spline edges, shared edge curves, one MANIFOLD_SOLID_BREP per part.
// Units are millimetres. The file keeps true geometry (no triangles), so CAD tools can dimension, fillet,
// offset and machine from it.
import { knotsToMult, type BSplineCurve, type BSplineSurface } from './bspline';

export type Pt3 = [number, number, number];
export interface CadVertex { p: Pt3 }
/** curve: absent = straight line a→b. */
export interface CadEdge { a: CadVertex; b: CadVertex; curve?: BSplineCurve }
export interface CadUse { edge: CadEdge; fwd: boolean }
export type CadSurface = { kind: 'plane'; o: Pt3; n: Pt3; x: Pt3 } | { kind: 'bspline'; s: BSplineSurface };
export interface CadFace {
  surf: CadSurface;
  /** true when the face's outward normal is the surface normal (∂u × ∂v for B-splines). */
  sense: boolean;
  outer: CadUse[]; holes: CadUse[][];
  /** Which side of the piece the face is on (revolved pieces): lets paint regions of kind 'face' colour whole B-rep faces. */
  tag?: 'outer' | 'inner' | 'top' | 'bottom';
  /** A point inside the face (revolved walls cut for paint): height z and pattern angle a; a is NaN on the flat rim, base and floor. */
  at?: [number, number];
}
/** Colours for the STEP file: palette[slot - 1] as '#rrggbb', and the slot of every face. Only whole faces and parts can carry a colour (walls cut along bands and stripes first). */
export interface StepPaint { palette: string[]; slotOf: (solid: CadSolid, face: CadFace) => number }
export interface CadSolid { name: string; part: string; faces: CadFace[] }

// 8 significant digits: 0.01 µm on a 100 mm part, ten times finer than the file's own 0.1 µm accuracy value, and about 30 % fewer characters than 12 digits.
const f = (v: number) => {
  const s = String(Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(8))).replace('e+', 'E').replace('e', 'E');   // shortest form: no trailing zeros
  return s.includes('E') ? s.replace(/^(-?\d+)E/, '$1.E') : /\./.test(s) ? s : `${s}.`;
};
const q = (s: string) => `'${s.replace(/'/g, "''").replace(/[^\x20-\x7e]/g, '_')}'`;

export function writeStep(solids: CadSolid[], base: string, paint?: StepPaint): Uint8Array {
  const out: string[] = [];
  let n = 0;
  const styled: number[] = [], styleOf = new Map<number, number>();
  // AP214 colour: COLOUR_RGB → fill style → surface style → presentation style, shared per colour; a STYLED_ITEM then points it at a face or a whole solid
  const style = (slot: number) => {
    let id = styleOf.get(slot);
    if (id === undefined) {
      const hex = (paint!.palette[slot - 1] ?? paint!.palette[0] ?? '#ece6dc').replace('#', '').padStart(6, '0'), rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const c = add(`COLOUR_RGB('',${f(rgb[0])},${f(rgb[1])},${f(rgb[2])})`), fa = add(`FILL_AREA_STYLE_COLOUR('',#${c})`), fs = add(`FILL_AREA_STYLE('',(#${fa}))`), sf = add(`SURFACE_STYLE_FILL_AREA(#${fs})`), ss = add(`SURFACE_SIDE_STYLE('',(#${sf}))`), su = add(`SURFACE_STYLE_USAGE(.BOTH.,#${ss})`);
      id = add(`PRESENTATION_STYLE_ASSIGNMENT((#${su}))`); styleOf.set(slot, id);
    }
    return id;
  };
  const add = (body: string) => { out.push(`#${++n}=${body};`); return n; };
  const pt = (p: ArrayLike<number>, o = 0) => add(`CARTESIAN_POINT('',(${f(p[o])},${f(p[o + 1])},${f(p[o + 2])}))`);
  const dir = (p: Pt3) => add(`DIRECTION('',(${f(p[0])},${f(p[1])},${f(p[2])}))`);
  const ref = (list: number[]) => list.map((i) => `#${i}`).join(',');
  const ints = (a: number[]) => a.join(',');
  const reals = (a: number[]) => a.map(f).join(',');
  const curveEnt = (c: BSplineCurve) => {
    const m = knotsToMult(c.knots), pts: number[] = [];
    for (let i = 0; i < c.ctrl.length; i += 3) pts.push(pt(c.ctrl, i));
    return add(`B_SPLINE_CURVE_WITH_KNOTS('',${c.degree},(${ref(pts)}),.UNSPECIFIED.,.F.,.F.,(${ints(m.mults)}),(${reals(m.knots)}),.UNSPECIFIED.)`);
  };
  const surfEnt = (s: BSplineSurface) => {
    const mu = knotsToMult(s.ku), mv = knotsToMult(s.kv), rows: string[] = [];
    for (let iu = 0; iu < s.nu; iu++) {
      const r: number[] = [];
      for (let iv = 0; iv < s.nv; iv++) r.push(pt(s.ctrl, (iu * s.nv + iv) * 3));
      rows.push(`(${ref(r)})`);
    }
    return add(`B_SPLINE_SURFACE_WITH_KNOTS('',${s.du},${s.dv},(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(${ints(mu.mults)}),(${ints(mv.mults)}),(${reals(mu.knots)}),(${reals(mv.knots)}),.UNSPECIFIED.)`);
  };

  out.push('ISO-10303-21;', 'HEADER;', `FILE_DESCRIPTION(('Modeller B-rep model, millimetres'),'2;1');`,
    `FILE_NAME(${q(`${base}.step`)},'${new Date().toISOString().slice(0, 19)}',('Modeller'),(''),'Modeller','Modeller','');`,
    `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 3 1 1 1 }'));`, 'ENDSEC;', 'DATA;');
  const app = add(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${app})`);
  const pctx = add(`PRODUCT_CONTEXT('',#${app},'mechanical')`), dctx = add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${app},'design')`);
  const lenU = add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`), angU = add(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`), solU = add(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const unc = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),#${lenU},'distance_accuracy_value','')`);
  const gctx = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenU},#${angU},#${solU}))REPRESENTATION_CONTEXT('Context','3D'))`);

  const used = new Set<string>();
  for (const solid of solids) {
    const vId = new Map<CadVertex, number>(), eId = new Map<CadEdge, number>();
    const vert = (v: CadVertex) => { let id = vId.get(v); if (id === undefined) { id = add(`VERTEX_POINT('',#${pt(v.p)})`); vId.set(v, id); } return id; };
    const edge = (e: CadEdge) => {
      let id = eId.get(e);
      if (id === undefined) {
        const a = vert(e.a), b = vert(e.b);
        let c: number;
        if (e.curve) c = curveEnt(e.curve);
        else {
          const dx = e.b.p[0] - e.a.p[0], dy = e.b.p[1] - e.a.p[1], dz = e.b.p[2] - e.a.p[2], len = Math.hypot(dx, dy, dz) || 1;
          c = add(`LINE('',#${pt(e.a.p)},#${add(`VECTOR('',#${dir([dx / len, dy / len, dz / len])},${f(len)})`)})`);
        }
        id = add(`EDGE_CURVE('',#${a},#${b},#${c},.T.)`); eId.set(e, id);
      }
      return id;
    };
    const loop = (uses: CadUse[]) => add(`EDGE_LOOP('',(${ref(uses.map((u) => add(`ORIENTED_EDGE('',*,*,#${edge(u.edge)},${u.fwd ? '.T.' : '.F.'})`)))}))`);
    const faces: number[] = [];
    for (const fc of solid.faces) {
      let sid: number;
      if (fc.surf.kind === 'plane') {
        const s = fc.surf, ax = add(`AXIS2_PLACEMENT_3D('',#${pt(s.o)},#${dir(s.n)},#${dir(s.x)})`);
        sid = add(`PLANE('',#${ax})`);
      } else sid = surfEnt(fc.surf.s);
      const bounds = [add(`FACE_OUTER_BOUND('',#${loop(fc.outer)},.T.)`), ...fc.holes.map((h) => add(`FACE_BOUND('',#${loop(h)},.T.)`))];
      faces.push(add(`ADVANCED_FACE('',(${ref(bounds)}),#${sid},${fc.sense ? '.T.' : '.F.'})`));
    }
    const shell = add(`CLOSED_SHELL('',(${ref(faces)}))`);
    let nm = solid.name || solid.part || 'part', k = 2; while (used.has(nm)) nm = `${solid.name}_${k++}`; used.add(nm);
    const brep = add(`MANIFOLD_SOLID_BREP(${q(nm)},#${shell})`);
    if (paint) {
      const slots = solid.faces.map((fc) => paint.slotOf(solid, fc));
      if (slots.every((v) => v === slots[0])) styled.push(add(`STYLED_ITEM('colour',(#${style(slots[0])}),#${brep})`));
      else slots.forEach((v, i) => styled.push(add(`STYLED_ITEM('colour',(#${style(v)}),#${faces[i]})`)));
    }
    const place = add(`AXIS2_PLACEMENT_3D('',#${pt([0, 0, 0])},#${dir([0, 0, 1])},#${dir([1, 0, 0])})`);
    const rep = add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${q(nm)},(#${place},#${brep}),#${gctx})`);
    const prod = add(`PRODUCT(${q(nm)},${q(nm)},'',(#${pctx}))`);
    add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#${prod}))`);
    const form = add(`PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',#${prod},.NOT_KNOWN.)`);
    const def = add(`PRODUCT_DEFINITION('design','',#${form},#${dctx})`);
    const pds = add(`PRODUCT_DEFINITION_SHAPE('','',#${def})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  }
  if (styled.length) add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${ref(styled)}),#${gctx})`);
  out.push('ENDSEC;', 'END-ISO-10303-21;');
  return new TextEncoder().encode(out.join('\n') + '\n');
}

/** Counts for the export report. */
export function cadStats(solids: CadSolid[]) {
  let faces = 0, nurbs = 0, planes = 0, ctrl = 0;
  for (const s of solids) for (const f2 of s.faces) { faces++; if (f2.surf.kind === 'plane') planes++; else { nurbs++; ctrl += f2.surf.s.nu * f2.surf.s.nv; } }
  return { solids: solids.length, faces, nurbs, planes, controlPoints: ctrl };
}
