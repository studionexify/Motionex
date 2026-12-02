// OpenCascade (through replicad) as the Modeller's CAD kernel. Lazy: nothing is loaded until a coaster, a stand or a
// CAD export asks for it. The wasm binary is passed in (the page ships it as a separate compressed file), so the
// bundle itself stays small.
import * as R from 'replicad';
import opencascade from 'replicad-opencascadejs';

export type Kernel = typeof R;
let ready: Promise<Kernel> | null = null;

/** Start the kernel from its wasm bytes (once). Later calls return the same instance. */
export function loadKernel(wasm: ArrayBuffer | Uint8Array): Promise<Kernel> {
  ready ??= (async () => {
    const bytes = wasm instanceof Uint8Array ? wasm : new Uint8Array(wasm);
    // The loader only knows how to fetch its wasm by URL. In a browser (page or worker) the unpacked bytes get a temporary blob URL;
    // in node the loader reads the file itself, so tests pass a path-based locateFile through `locate`.
    const browser = typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined' || typeof (globalThis as { document?: unknown }).document !== 'undefined';
    let url: string | null = null;
    const opts: Record<string, unknown> = browser
      ? { locateFile: () => (url ??= URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/wasm' }))) }
      : { wasmBinary: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)(opts);
    if (url) URL.revokeObjectURL(url);
    R.setOC(oc as never);
    return R;
  })();
  return ready;
}
export const kernelLoaded = () => ready !== null;
