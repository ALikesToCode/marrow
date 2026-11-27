// The sample's build step: load every module in src, check that index.js exports something,
// and write the export list to dist/exports.json. A module that fails to load fails the build.
import { mkdir, readdir, writeFile } from 'node:fs/promises';

const srcDir = new URL('./src/', import.meta.url);
const files = (await readdir(srcDir)).filter((name) => name.endsWith('.js')).sort();
for (const file of files) await import(new URL(file, srcDir).href);

const index = await import(new URL('index.js', srcDir).href);
const exported = Object.keys(index).sort();
if (exported.length === 0) {
  console.error('Build failed: src/index.js exports nothing.');
  process.exit(1);
}

await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
await writeFile(new URL('./dist/exports.json', import.meta.url), `${JSON.stringify(exported, null, 2)}\n`);
console.log(`Built ${files.length} modules. Exports: ${exported.join(', ')}.`);
