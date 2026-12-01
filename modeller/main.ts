// Motionex Modeller: the product generator (vases, pendants, table shades with stands, bowls, coaster sets)
// without motions, slicing or printers. Designs are CAD (B-rep); exports STEP (CAD) plus STL, 3MF, OBJ, PLY and AMF (mesh). Runs as one self-contained page.
import JSZip from 'jszip';
import { mountStudio } from '../src/workbench/studio';
import MeshWorker from '../src/workbench/mesh.worker?worker&inline';
import '../src/workbench/studio.css';

type Downloads = { save(o: { filename: string; data: Blob | Uint8Array | ArrayBuffer }): Promise<unknown> };
const claude = (window as unknown as { claude?: { use(n: string): Promise<unknown> } }).claude;
// Viewer hosts only accept a short list of file types, so 3D files travel inside a .zip there.
const DIRECT = /\.(zip|txt|json|md|csv|svg|html|pdf)$/i;

function anchorSave(name: string, data: Uint8Array) {
  const url = URL.createObjectURL(new Blob([data as BlobPart]));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function save(name: string, data: Uint8Array) {
  let dl: Downloads | null = null;
  try { dl = (await claude?.use('downloads')) as Downloads | null ?? null; } catch { dl = null; }
  if (!dl) { anchorSave(name, data); return; }
  if (!DIRECT.test(name)) {
    const z = new JSZip(); z.file(name, data, { compression: 'STORE' });
    data = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    name = `${name}.zip`;
  }
  try { await dl.save({ filename: name, data: data as Uint8Array }); }
  catch (e) { if ((e as { code?: string })?.code === 'declined') throw Object.assign(new Error('declined'), { code: 'declined' }); throw e; }
}

// The CAD kernel (OpenCascade, 22 MB) ships as a separate gzip file (base64 text) next to the page and is unpacked only when a coaster
// or a CAD export needs it.
async function cadWasm(): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(new URL('occt.gz.b64.txt', location.href).href);
    if (!res.ok) return null;
    const b64 = (await res.text()).trim();
    // base64 text (an allowed file type on every host) -> gzip bytes -> wasm bytes
    const gz = await fetch(`data:application/octet-stream;base64,${b64}`);
    return await new Response(gz.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch { return null; }
}

const mem = new Map<string, unknown>();
mountStudio(document.getElementById('app')!, {
  mode: 'modeller',
  save,
  meshWorker: () => new MeshWorker(),
  cadWasm,
  storage: { async get<T>(k: string) { return mem.get(k) as T | undefined; }, async set(k: string, v: unknown) { mem.set(k, v); } },
});
