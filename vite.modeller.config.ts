import { defineConfig } from 'vite';

// Modeller build: `npm run build:modeller` → dist-modeller/ (one JS + one CSS file, the worker inlined),
// then scripts/inline-modeller.mjs folds them into a single self-contained page.
export default defineConfig({
  root: 'modeller',
  base: './',
  publicDir: false,
  worker: { format: 'iife' },
  build: {
    outDir: '../dist-modeller', emptyOutDir: true, chunkSizeWarningLimit: 6000, cssCodeSplit: false, minify: 'esbuild',
    lib: { entry: 'main.ts', formats: ['iife'], name: 'MotionexModeller', fileName: () => 'modeller.js' },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
});
