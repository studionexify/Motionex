// What the Modeller offers: only designs that build as valid, light CAD (see the surveys in tests/cad). Anything else is removed from the pickers.
import { warped, warpable, type Design } from '../workbench/design';
/** Measured on a vase and a bowl (tests/cad/vsurvey.test.ts): only these fit within 0.01 mm and stay light (STEP 3-11 MB). Every other relief is 20-80 MB or off by up to 0.3 mm. Rings on a bowl are 38 MB, so bowls do not offer them. */
export const VASE_RELIEFS: string[] = ['smooth', 'ribbed', 'twist', 'wavy', 'vwaves', 'rings', 'interference'];
/** Patterns whose traced, knife-sharp outlines the kernel combines with the plate (tests/cad/survey.test.ts). Every other pattern is built as a fitted B-spline height surface with softened edges. */
export const EXACT_PATTERNS: Set<string> = new Set(["adire","argyle","basketweave","brick","bubbles","bumps","chainmail","chevron","circuit","coffers","concdia","concsq","crochet","crosshatch","denimtwill","diaglines","diagwaves","dialattice","diamond","dimples","doric","dotgrid","dotshex","eggcrate","fins","grooves","guilloche","hammered","herringbone","hexcells","hexdomes","hexring","honeycomb","houndstooth","huiwen","icecrack","interference","kagome","kente","khatam","kikko","kuba","mashrabiya","meander","navajo","ndebele","netcross","netdiamond","nethex","netround","netslots","netsquare","nettri","netwave","opus","pinecone","pixel","polka","pyramid","quilted","ribbed","rinceau","ringdots","ringhex","rings","saddles","samekomon","sand","sayagata","selbu","smocking","star8","studs","tartan","tatewaku","trigrid","truchetdiag","uroko","voronoi","vwaves","waffle","wanzi","wavy","woodgrain","xicalcoliuhqui","zellige","ziggurat","zulu"]);   // measured: each builds as a valid solid, changes the plate, in under about 80 s, STEP under 8 MB (tests/cad/survey.test.ts)
/** Coaster patterns offered: null = every pattern (each has CAD, one way or the other). */
export const COASTER_PATTERNS: Set<string> | null = null;
/** Surveyed and dropped: no usable CAD (tests/cad/survey2.test.ts). */
export const NO_CAD_PATTERNS = new Set<string>(['ripple']);
/** Can this coaster pattern be turned, swirled and stretched in the exact CAD? Smooth patterns and every pattern built as a height surface can. */
export const warpableCad = (rl: Design['relief']) => warpable(rl) || (rl.kind !== 'image' && !EXACT_PATTERNS.has(rl.kind));
/** A reason when this design's relief is not offered in CAD, else null. */
export function relieflistAllowed(d: Design): string | null {
  if (d.family === 'coaster') return null;
  if (d.relief.kind !== 'image' && !VASE_RELIEFS.includes(d.relief.kind)) return `${d.relief.kind} relief is mesh only on this part`;
  if (d.relief.kind !== 'smooth' && (d.relief.side ?? 'outside') !== 'outside') return 'ribs on the inside are not available as light exact CAD';
  return null;
}

/** Is this relief offered for this family? Coasters: the patterns that passed the survey; the vase family: plain and outside ribs. */
export function offers(family: string, id: string): boolean {
  if (id === 'image') return true;   // an imported SVG, DXF or text (kept as exact outlines)
  if (family === 'coaster' || family === 'keychain') return !NO_CAD_PATTERNS.has(id) && (COASTER_PATTERNS ? COASTER_PATTERNS.has(id) : true);
  if (family === 'bowl' && id === 'rings') return false;
  return !NO_CAD_PATTERNS.has(id);   // vase family: every relief is offered; those outside VASE_RELIEFS export as mesh only (relieflistAllowed)
}
/** Put a design back inside what the CAD model can do (an old saved design may use a relief that was removed). */
export function sanitizeDesign(d: Design): void {
  if (d.family === 'coaster' && d.coaster?.mode === 'through' && d.relief.kind !== 'smooth' && d.relief.kind !== 'image' && !EXACT_PATTERNS.has(d.relief.kind)) d.coaster.mode = 'emboss';   // cut-through needs the traced outlines; a height surface has no holes
  if (d.family === 'coaster' && warped(d.relief) && !warpableCad(d.relief)) d.relief = { ...d.relief, rot: undefined, swirl: undefined, aspect: undefined, slant: undefined, rowShift: undefined };   // the exact CAD builds only smooth patterns once edited
  if (!offers(d.family, d.relief.kind)) d.relief = { ...d.relief, kind: 'smooth', depth: 0, count: 0 };
  if (d.family !== 'coaster' && d.relief.kind !== 'smooth') d.relief.side = 'outside';
  if (d.relief.kind === 'image' && !d.relief.vec) d.relief = { ...d.relief, kind: 'smooth', depth: 0, count: 0 };   // a bitmap has no exact outline
  if (d.relief.kind === 'image') d.relief.invert = false;
}
