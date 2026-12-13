// Copies the built Modeller page into a NexOp checkout: <nexop>/app/modules/modeller/index.html.
// Usage: npm run sync:nexop -- <path to the NexOp checkout>   (or set NEXOP_DIR). Builds first; commit and push NexOp yourself.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const nexop = resolve(process.argv[2] || process.env.NEXOP_DIR || '');
if (!process.argv[2] && !process.env.NEXOP_DIR) throw new Error('Give the NexOp checkout: npm run sync:nexop -- <path>  (or set NEXOP_DIR)');
if (!existsSync(join(nexop, 'app', 'public', 'apps.json'))) throw new Error(`${nexop} is not a NexOp checkout (no app/public/apps.json)`);
execSync('npm run build:modeller', { stdio: 'inherit' });
const dir = join(nexop, 'app', 'modules', 'modeller'); mkdirSync(dir, { recursive: true });
copyFileSync('dist-modeller/modeller.html', join(dir, 'index.html'));
console.log(`copied ${(statSync(join(dir, 'index.html')).size / 1048576).toFixed(2)} MB to ${join(dir, 'index.html')}\nNext: git add app/modules/modeller && commit and push NexOp.`);
