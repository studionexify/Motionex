// Builds the full-quality mesh (and STL / 3MF / OBJ… files) off the main thread.
import { buildMesh, exportSolids, meshToStl, type ExportScope } from './meshbuild';
import { isCadFormat, writeModel, type ModelFormat } from '../io/modelexport';
import { writeStep } from '../io/step';
import { cadSolids } from './cadbuild';
self.onmessage = async (e: MessageEvent<{ id: number; kind: 'view' | 'stl' | 'file'; quality?: 'quick' | 'view'; key?: string; design: any; format?: ModelFormat; base?: string; scope?: ExportScope }>) => {
  const { id, kind, design, quality = 'view', key = '' } = e.data;
  try {
    if (kind === 'stl') { const b = meshToStl(buildMesh(design, 'export')); (self as any).postMessage({ id, ok: true, stl: b }, [b]); return; }
    if (kind === 'file') {
      if (e.data.format && isCadFormat(e.data.format)) { const base = e.data.base ?? 'model'; const f = { name: `${base}.step`, data: writeStep(cadSolids(design, e.data.scope), base), mime: 'model/step' }; (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return; }
      const f = await writeModel(exportSolids(design, e.data.scope), e.data.format ?? 'stl', e.data.base ?? 'model', design.paint ? { palette: design.paint.palette } : undefined);
      (self as any).postMessage({ id, ok: true, file: f }, [f.data.buffer]); return;
    }
    const m = buildMesh(design, quality);
    (self as any).postMessage({ id, ok: true, mesh: m, q: quality, key }, [m.position.buffer, m.normal.buffer, m.src.buffer, m.outer.pos.buffer]);
  } catch (err) { (self as any).postMessage({ id, ok: false, error: String((err as Error)?.message ?? err) }); }
};
