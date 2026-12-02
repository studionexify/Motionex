// File names for exports: built from what the piece is (family, outline, section, relief or pattern, size, colours), plus a short
// code of the full design, so two different designs never share a name and the same design always gets the same one.
import type { Design } from './design';
import { isStandPart } from './fitting';
import { fittingOf } from './fitting';
import { paintActive, slotsUsed } from './paint';

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const num = (v: number) => String(Math.round(v * 10) / 10).replace('.', 'p');

/** Short stable code of everything that shapes the piece (not its name, not the colours' palette order). */
export function designCode(d: Design): string {
  const { name: _n, ...rest } = d as Design & { _id?: string };
  delete (rest as { _id?: string })._id;
  const s = JSON.stringify(rest);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36).padStart(6, '0').slice(0, 5);
}

export function exportName(d: Design, scope: 'all' | 'plate' | 'case' = 'all'): string {
  const parts: string[] = [];
  const custom = d.name && d.name !== 'Untitled piece' ? slugify(d.name) : '';
  if (custom) parts.push(custom);
  const rl = d.relief, reliefOn = rl.kind !== 'smooth' && rl.depth !== 0;
  const relief = reliefOn ? `${slugify(String(rl.kind))}-${Math.round(rl.count)}x${num(Math.abs(rl.depth))}${rl.depth < 0 ? 'in' : ''}` : 'smooth';
  if (d.family === 'coaster' && d.coaster) {
    const c = d.coaster;
    parts.push('coasters', `${c.count}x`, slugify(c.shape), relief, c.mode, `${num(c.diameter)}mm`, `${num(c.thickness)}t`);
    if (c.caseOn) parts.push('case');
    if (scope !== 'all') parts.push(`only-${scope}`);
  } else {
    parts.push(isStandPart(d) ? `${d.family}-stand-${slugify(fittingOf(d).stand)}` : d.family);
    if (slugify(d.outline) !== d.family) parts.push(slugify(d.outline));   // 'vase-vase' says nothing twice
    if (d.section !== 'round') parts.push(`${d.section}${Math.round(d.sides)}`);
    if (d.twist) parts.push(`twist${Math.round(d.twist)}`);
    parts.push(relief, `${num(d.maxDiameter)}x${num(d.height)}mm`);
    if (!d.openBottom && d.family !== 'bowl') parts.push(`w${num(d.wall)}`);
  }
  if (paintActive(d)) parts.push(`${slotsUsed(d)}colour`);
  parts.push(designCode(d));
  return parts.filter(Boolean).join('-').replace(/-+/g, '-').slice(0, 120).replace(/-$/, '');
}
