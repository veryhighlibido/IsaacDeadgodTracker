// Bundles a script from scripts/ (and the TS sources it imports) into a single
// runnable file, because the tracker uses extensionless TS imports that plain
// Node cannot resolve. Usage: node scripts/bundle.mjs <script> <out-name>
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const [script = 'check-saves.mjs', name = 'check-saves'] = process.argv.slice(2);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.cache');
const out = join(outDir, `${name}.cjs`);

await build({
  root,
  configFile: false,
  logLevel: 'warning',
  build: {
    ssr: join(root, 'scripts', script),
    outDir,
    emptyOutDir: false,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: `${name}.cjs`, format: 'cjs' } },
  },
});

console.log(out);
