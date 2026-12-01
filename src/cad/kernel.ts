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
    const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)({ wasmBinary: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    R.setOC(oc as never);
    return R;
  })();
  return ready;
}
export const kernelLoaded = () => ready !== null;
