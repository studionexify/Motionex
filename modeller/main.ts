// Modeller: the product generator (vases, pendants, table shades with stands, bowls, coaster sets, keychains)
// with a G-code step (path effects) and a slicer. Designs are CAD (B-rep); exports STEP (CAD) plus STL, 3MF, OBJ, PLY and AMF (mesh). Runs as one self-contained page.
import JSZip from 'jszip';
import { mountStudio } from '../src/workbench/studio';
import MeshWorker from '../src/workbench/mesh.worker?worker&inline';
import SliceWorker from '../src/workbench/slice.worker?worker&inline';
import '../src/workbench/studio.css';
import { idb } from './idb';
import { startPwa } from './pwa';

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

// The CAD kernel (OpenCascade, 22 MB wasm) travels inside the page as gzip + base64 text (<script type="text/plain" id="occt-b64">):
// no file fetch can fail in any host. It is only decoded and started when a coaster, a stand or a CAD export needs it.
async function cadWasm(): Promise<ArrayBuffer | null> {
  const step = (m: string): never => { throw new Error(m); };
  const el = document.getElementById('occt-b64');
  if (!el || !el.textContent) step('the kernel data is not in the page');
  let bin = '';
  try { bin = atob(el!.textContent!.trim()); } catch (e) { step(`base64 decode failed (${(e as Error).message})`); }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (typeof DecompressionStream === 'undefined') step('this browser has no gzip support (DecompressionStream)');
  try {
    return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch (e) { return step(`unpacking failed (${(e as Error).message})`); }
}

mountStudio(document.getElementById('app')!, {
  mode: 'modeller',
  save,
  meshWorker: () => new MeshWorker(),
  worker: () => new SliceWorker(),
  cadWasm,
  storage: idb,
});
startPwa();
