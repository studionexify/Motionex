// Text as exact outlines: glyph paths from bundled open fonts (opentype.js), so the CAD relief is made of the letters' own
// curves and the picture preview is drawn from the same outlines (no browser font is involved).
import opentype from 'opentype.js';
import sans from '@fontsource/roboto/files/roboto-latin-700-normal.woff?inline';
import serif from '@fontsource/lora/files/lora-latin-700-normal.woff?inline';
import mono from '@fontsource/roboto-mono/files/roboto-mono-latin-500-normal.woff?inline';
import script from '@fontsource/pacifico/files/pacifico-latin-400-normal.woff?inline';
import bold from '@fontsource/anton/files/anton-latin-400-normal.woff?inline';
import { normaliseLoops, pathToLoops, type VectorRelief } from './vectorImport';

/** The fonts the page offers, by the CSS font string the picker uses. */
const SOURCES: Record<string, string> = { 'Georgia, serif': serif, 'system-ui, sans-serif': sans, '"Courier New", monospace': mono, '"Brush Script MT", cursive': script, 'Impact, sans-serif': bold };
const cache = new Map<string, opentype.Font>();
function load(css: string): opentype.Font {
  let f = cache.get(css);
  if (!f) {
    const url = SOURCES[css] ?? sans;
    let bytes: Uint8Array;
    if (url.startsWith('data:')) { const bin = atob(url.slice(url.indexOf(',') + 1)); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); }
    else { // tests under node: the bundler leaves a file path; a test sets __nodeFs to read it
      const fs = (globalThis as { __nodeFs?: { readFileSync(p: string): Uint8Array } }).__nodeFs;
      if (!fs) throw new Error('font data is not embedded in this build');
      bytes = fs.readFileSync(`${(globalThis as { process?: { cwd(): string } }).process!.cwd()}${url.split('?')[0]}`);
    }
    f = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer); cache.set(css, f);
  }
  return f;
}
/** The text as a glyph path in pixels (y down), size 120 like the picture preview. */
export function textPath(text: string, css: string, size = 120): opentype.Path { return load(css).getPath(text || ' ', 0, 0, size, { kerning: true }); }

/** The text as closed loops in the unit tile (stretched, v up), letters' counters as holes. */
export function textVector(text: string, css: string): VectorRelief | null {
  const path = textPath(text, css);
  const v = pathToLoops(path.commands as never);
  if (!v.loops.length) return null;
  return normaliseLoops(v, true, 0.07);   // a margin keeps repeated tiles apart
}
