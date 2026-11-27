// Scores an output directory against the practice reference with the kit's own checker.
// node tools/score.mjs <kit> <outdir>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [kit, out] = process.argv.slice(2);
const { points } = await import(pathToFileURL(join(kit, 'program', 'scorer', 'checker', 'check.mjs')).href);
const manifest = JSON.parse(readFileSync(join(kit, 'practice', 'reference', 'manifest.json'), 'utf8'));
let sum = 0;
for (const inst of manifest.instances) {
  const files = { 'image.png': new Uint8Array(readFileSync(join(kit, 'practice', 'input', inst.id, 'image.png'))) };
  const outputs = { 'image.png': new Uint8Array(readFileSync(join(out, inst.id, 'image.png'))) };
  const r = points(files, inst.key, outputs);
  sum += r.points;
  console.log(`${inst.id} ${inst.key.theme.padEnd(5)} ${r.points.toFixed(1).padStart(7)}  ${r.detail}`);
}
console.log(`score ${Math.round((1000 * sum) / manifest.instances.length)}`);
