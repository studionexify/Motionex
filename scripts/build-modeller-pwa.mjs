// Builds the installable, offline Modeller for your own domain: dist-modeller-pwa/ (static files, no server).
// Needs `npm run build:modeller` first (it reads dist-modeller/modeller.html).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url), out = new URL('dist-modeller-pwa/', root);
mkdirSync(new URL('icons/', out), { recursive: true });
const icons = ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
for (const f of icons) copyFileSync(new URL(`modeller/icons/${f}`, root), new URL(`icons/${f}`, out));
const fragment = readFileSync(new URL('dist-modeller/modeller.html', root), 'utf8').replace(/<meta name="claude:viewport-fit-sides"[^>]*>\s*/, '');
const index = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#1d2026"><meta name="description" content="Design vases, lamps, bowls and coaster sets, paint them, and export STL, 3MF, OBJ, PLY or AMF. Runs on your own device, offline.">
<link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./icons/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="./icons/icon-192.png">
</head><body>${fragment}</body></html>`;
writeFileSync(new URL('index.html', out), index);
writeFileSync(new URL('manifest.webmanifest', out), JSON.stringify({
  name: 'Motionex Modeller', short_name: 'Modeller', description: 'Design and export 3D-printable vases, lamps, bowls and coasters. Works offline.',
  start_url: './', scope: './', id: './', display: 'standalone', orientation: 'any', background_color: '#1d2026', theme_color: '#1d2026', categories: ['design', 'productivity'],
  icons: [
    { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
  ],
}, null, 2));
const hash = createHash('sha256').update(index).update(icons.map((f) => readFileSync(new URL(`icons/${f}`, out)).toString('base64')).join('')).digest('hex').slice(0, 12);
writeFileSync(new URL('sw.js', out), `// Modeller service worker: precaches the whole app so it opens offline. A new build installs beside the old one and waits
// until the page asks it to take over (the "new version ready" prompt).
const CACHE = 'modeller-${hash}';
const ASSETS = ['./', './index.html', './manifest.webmanifest', ${icons.map((f) => `'./icons/${f}'`).join(', ')}];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('modeller-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.match(r, { ignoreSearch: true }).then((hit) => hit || (r.mode === 'navigate' ? caches.match('./index.html') : undefined) || fetch(r)));
});
`);
writeFileSync(new URL('_headers', out), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin

/sw.js
  Cache-Control: no-cache

/index.html
  Cache-Control: no-cache

/manifest.webmanifest
  Content-Type: application/manifest+json
  Cache-Control: no-cache

/icons/*
  Cache-Control: public, max-age=86400
`);
console.log(`dist-modeller-pwa/ ready (cache modeller-${hash}, ${(index.length / 1048576).toFixed(2)} MB page)`);
