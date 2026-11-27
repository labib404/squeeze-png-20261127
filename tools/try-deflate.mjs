// Development probe: my deflate against zlib -9 on one form/filter of each practice instance, checked by inflate.
// node tools/try-deflate.mjs <kit>/practice [chain] [iterations]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { readPng } from '../src/png.js';
import { formsOf, filtered } from '../src/forms.js';
import { zlibCompress, findMatches } from '../src/deflate.js';

const practice = process.argv[2];
const chain = Number(process.argv[3] ?? 64);
const iterations = Number(process.argv[4] ?? 4);
const only = process.argv[5];
const manifest = JSON.parse(readFileSync(join(practice, 'reference', 'manifest.json'), 'utf8'));
let total = 0;
for (const inst of manifest.instances) {
  if (only && inst.id !== only) continue;
  const { width, height, rgba } = readPng(readFileSync(join(practice, 'input', inst.id, 'image.png')));
  const forms = formsOf(rgba, width);
  const form = forms[forms.length - 1].colourType === 3 ? forms[0] : forms[forms.length - 1];
  const raw = filtered(form, width, height, 0);
  const z9 = deflateSync(raw, { level: 9, memLevel: 9 });
  const t0 = performance.now();
  const s = width * form.bpp + 1;
  const m = findMatches(raw, { chain, rowDists: [form.bpp, s, 2 * s, 3 * s] });
  const t1 = performance.now();
  const mine = zlibCompress(raw, { iterations, matches: m });
  const t2 = performance.now();
  const ok = Buffer.compare(inflateSync(mine), Buffer.from(raw)) === 0;
  total += t2 - t0;
  console.log(`${inst.id} ${form.name} raw ${raw.length} zlib9 ${z9.length} mine ${mine.length} (${((100 * mine.length) / z9.length).toFixed(1)}%) ok ${ok} match ${Math.round(t1 - t0)}ms parse ${Math.round(t2 - t1)}ms pairs ${m.off[raw.length]}`);
}
console.log('total ms', Math.round(total));
