import fs from 'node:fs';
import path from 'node:path';
import { loadKernel } from '../../src/cad/kernel';
export const kernel = () => loadKernel(fs.readFileSync(path.resolve('node_modules/replicad-opencascadejs/dist/replicad_single.wasm')));
