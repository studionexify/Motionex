// Builds the full-quality mesh (and STL / 3MF / OBJ… files) off the main thread.
import { buildMesh, exportSolids, meshToStl, type ExportScope } from './meshbuild';
import { isCadFormat, writeModel, type ModelFormat } from '../io/modelexport';
import { writeStep } from '../io/step';
import { cadSolids } from './cadbuild';
import { kernelLoaded, loadKernel, type Kernel } from '../cad/kernel';
import { cadBuiltMesh, cadExportSolids, cadFamily, cadRevolvedExportSolids, cadRevolvedMesh, cadRevolvedStepBytes, cadStepBytes, cadUnsupported, isRevolved } from '../cad/builtCad';
import { progress, setProgressSink } from '../cad/progress';
import { relieflistAllowed } from '../cad/allowed';
import { fitMeshes, fitSolids, fitStep, type FitLayout, type FitParams } from '../cad/fitCad';
import { keychainCadReason } from '../cad/keychainCad';
import type { ExportDetail } from '../cad/coasterMesh';
let K: Kernel | null = null;
let curId = 0;
setProgressSink((label, overall) => (self as any).postMessage({ kind: 'progress', id: curId, label, overall }));
self.onmessage = async (e: MessageEvent<{ id: number; kind: 'view' | 'stl' | 'file' | 'init' | 'cad' | 'fit'; wasm?: ArrayBuffer; quality?: 'quick' | 'view'; key?: string; design: any; fit?: FitParams; layout?: FitLayout; format?: ModelFormat; base?: string; scope?: ExportScope; detail?: ExportDetail; strict?: boolean }>) => {
  const { id, kind, design, quality = 'view', key = '' } = e.data;
  curId = id;
  try {
    // Modeller exports must come from the B-rep: with no kernel, or a design the kernel cannot build, say so instead of writing a plain mesh.
    // keychains with a bitmap picture or a surface pattern have no B-rep: they still export as the preview mesh
    const flat = design?.family === 'keychain' && (!K || !!keychainCadReason(design));   // cheap check: no kernel build per message
    if (kind === 'file' && e.data.strict && !flat) {
      if (!K) throw new Error('The CAD kernel is not ready, so nothing was exported. Wait for it to start and export again.');
      const why = isRevolved(design) ? relieflistAllowed(design) : cadUnsupported(K, design);
      if (why && (isCadFormat(e.data.format ?? 'stl') || !isRevolved(design))) throw new Error(`Not exported, because it cannot be built as exact CAD: ${why}. Choose a mesh format (STL, 3MF, OBJ…) instead.`);
    }
    if (kind === 'fit') {   // the lamp connector pair: preview meshes, or a file
      if (!K) throw new Error('CAD kernel not loaded');
      const fit = e.data.fit!, base = e.data.base ?? 'fit';
      if (!e.data.format) { const parts = fitMeshes(K, fit, e.data.layout ?? 'assembled'); (self as any).postMessage({ id, ok: true, kind: 'fit', parts }, parts.flatMap((q) => [q.pos.buffer, q.normal.buffer, q.idx.buffer])); return; }
      const f = isCadFormat(e.data.format) ? { name: `${base}.step`, data: await fitStep(K, fit), mime: 'model/step' } : await writeModel(fitSolids(K, fit), e.data.format, base);
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    if (kind === 'init') { K = await loadKernel(e.data.wasm!); (self as any).postMessage({ id, ok: true, kind: 'init' }); return; }
    if (kind === 'cad') {
      if (!K) throw new Error('CAD kernel not loaded');
      const t0 = performance.now();
      if (isRevolved(design)) {
        const bad = relieflistAllowed(design);
        if (bad) { (self as any).postMessage({ id, ok: false, kind: 'cad', unsupported: true, error: bad, q: 'cad', key }); return; }
        const m = await cadRevolvedMesh(K, design, 'view');
        (self as any).postMessage({ id, ok: true, kind: 'cad', mesh: m, q: 'cad', key, ms: Math.round(performance.now() - t0) }, [m.position.buffer, m.normal.buffer, m.src.buffer, m.outer.pos.buffer, m.edges.buffer]); return;
      }
      const why = cadUnsupported(K, design);
      if (why) { (self as any).postMessage({ id, ok: false, kind: 'cad', unsupported: true, error: why, q: 'cad', key }); return; }
      const m = cadBuiltMesh(K, design, 'view');
      (self as any).postMessage({ id, ok: true, kind: 'cad', mesh: m, q: 'cad', key, ms: Math.round(performance.now() - t0) }, [m.position.buffer, m.normal.buffer, m.src.buffer, m.outer.pos.buffer, m.edges.buffer]); return;
    }
    if (kind === 'stl') { const b = meshToStl(buildMesh(design, 'export')); (self as any).postMessage({ id, ok: true, stl: b }, [b]); return; }
    if (kind === 'file' && K && isRevolved(design) && isCadFormat(e.data.format ?? 'stl') && !relieflistAllowed(design)) {
      const base = e.data.base ?? 'model';
      const f = { name: `${base}.step`, data: await cadRevolvedStepBytes(K, design, base), mime: 'model/step' };
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    if (kind === 'file' && K && isRevolved(design) && !isCadFormat(e.data.format ?? 'stl') && !relieflistAllowed(design)) {
      const base = e.data.base ?? 'model';
      const f = await writeModel(await cadRevolvedExportSolids(K, design, e.data.detail), (e.data.format ?? 'stl') as never, base, design.paint ? { palette: design.paint.palette } : undefined);
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    if (kind === 'file' && K && cadFamily(design) && !isRevolved(design) && !cadUnsupported(K, design)) {
      progress('Writing the file', 0);
      const base = e.data.base ?? 'model', fmt = e.data.format ?? 'stl';
      const f = isCadFormat(fmt)
        ? { name: `${base}.step`, data: await cadStepBytes(K, design, e.data.scope ?? 'all'), mime: 'model/step' }
        : await writeModel(cadExportSolids(K, design, e.data.scope ?? 'all', e.data.detail), fmt, base, design.paint ? { palette: design.paint.palette } : undefined);
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    if (kind === 'file') {
      if (e.data.format && isCadFormat(e.data.format)) { const base = e.data.base ?? 'model'; const f = { name: `${base}.step`, data: writeStep(cadSolids(design, e.data.scope), base), mime: 'model/step' }; (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return; }
      const f = await writeModel(exportSolids(design, e.data.scope, e.data.detail === 'fast' ? 'view' : 'export'), e.data.format ?? 'stl', e.data.base ?? 'model', design.paint ? { palette: design.paint.palette } : undefined);
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    const m = buildMesh(design, quality);
    (self as any).postMessage({ id, ok: true, kind: 'view', mesh: m, q: quality, key }, [m.position.buffer, m.normal.buffer, m.src.buffer, m.outer.pos.buffer]);
  } catch (err) { (self as any).postMessage({ id, ok: false, error: String((err as Error)?.message ?? err) }); }
};

void kernelLoaded; void progress;
