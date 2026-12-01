// Folds dist-modeller/modeller.{js,css} into one HTML fragment: dist-modeller/modeller.html (an Artifact page).
import { readFileSync, writeFileSync } from 'node:fs';
const d = new URL('../dist-modeller/', import.meta.url);
const page = readFileSync(new URL('../modeller/page.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('modeller.js', d), 'utf8').replace(/<\/script/gi, '<\\/script');
const css = readFileSync(new URL('style.css', d), 'utf8').replace(/<\/style/gi, '<\\/style');
const out = page.replace('<!--CSS-->', () => `<style>${css}</style>`).replace('<!--JS-->', () => `<script>${js}</script>`);
writeFileSync(new URL('modeller.html', d), out);
console.log(`dist-modeller/modeller.html  ${(out.length / 1048576).toFixed(2)} MB`);

// The CAD kernel's wasm, gzipped (named .gz.wasm because the page host only serves known extensions), as a separate file next to the page (the page fetches and unpacks it on demand).
import { gzipSync } from 'node:zlib';
const wasm = readFileSync(new URL('../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url));
const gz = gzipSync(wasm, { level: 9 });
writeFileSync(new URL('occt.gz.b64.txt', d), gz.toString('base64'));
console.log(`dist-modeller/occt.gz.b64.txt  ${((gz.length * 4) / 3 / 1048576).toFixed(2)} MB`);
