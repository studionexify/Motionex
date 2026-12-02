import { defineConfig, type Plugin } from 'vite';

/** The kernel's loader names its wasm file with `new URL(…, import.meta.url)`, which the library build would inline (22 MB) into the page.
 *  The wasm is passed in as bytes (a separate gzip file), so that reference is cut out. */
const noInlineWasm = (): Plugin => ({
  name: 'no-inline-occt-wasm', enforce: 'pre',
  transform(code, id) { return id.includes('replicad_single') ? code.replace(/new URL\("replicad_single\.wasm",import\.meta\.url\)/g, '"replicad_single.wasm"') : null; },
});

// Modeller build: `npm run build:modeller` → dist-modeller/ (one JS + one CSS file, the worker inlined),
// then scripts/inline-modeller.mjs folds them into a single self-contained page.
export default defineConfig({
  root: 'modeller',
  base: './',
  publicDir: false,
  plugins: [noInlineWasm()],
  worker: { format: 'iife', plugins: () => [noInlineWasm()] },
  build: {
    outDir: '../dist-modeller', emptyOutDir: true, chunkSizeWarningLimit: 6000, cssCodeSplit: false, minify: 'esbuild',
    lib: { entry: 'main.ts', formats: ['iife'], name: 'MotionexModeller', fileName: () => 'modeller.js' },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
