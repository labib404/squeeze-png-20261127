// Development probe: for each practice instance, every form and filter choice weighed by zlib -9, with timings.
// node tools/explore.mjs <kit>/practice
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { readPng } from '../src/png.js';
import { formsOf, filtered } from '../src/forms.js';

const practice = process.argv[2];
const manifest = JSON.parse(readFileSync(join(practice, 'reference', 'manifest.json'), 'utf8'));
const choices = (process.argv[3] ?? '0,1,2,3,4,minsum,entropy,brute').split(',').map((c) => (/^\d$/.test(c) ? Number(c) : c));
for (const inst of manifest.instances) {
  const { width, height, rgba } = readPng(readFileSync(join(practice, 'input', inst.id, 'image.png')));
  const forms = formsOf(rgba, width);
  const rows = [];
  for (const form of forms) {
    for (const choice of choices) {
      if (form.colourType === 3 && form.name === 'palette-count' && choice !== 0) continue;
      const t0 = performance.now();
      const raw = filtered(form, width, height, choice);
      const t1 = performance.now();
      const z = deflateSync(raw, { level: 9, memLevel: 9 });
      const t2 = performance.now();
      const extra = (form.plte ? 12 + form.plte.length : 0) + (form.trns ? 12 + form.trns.length : 0) + 57;
      rows.push({ k: `${form.name}/${choice}`, bytes: z.length + extra, ft: Math.round(t1 - t0), zt: Math.round(t2 - t1) });
    }
  }
  rows.sort((a, b) => a.bytes - b.bytes);
  const key = inst.key;
  const pts = (b) => Math.max(0, Math.min(1000, (1000 * (key.floor_bytes - b)) / (key.floor_bytes - key.target_bytes))).toFixed(1);
  console.log(`${inst.id} ${key.theme} scale ${key.scale_bytes}`);
  for (const r of rows.slice(0, 6)) console.log(`   ${r.k.padEnd(22)} ${String(r.bytes).padStart(8)}  pts ${pts(r.bytes)}  filter ${r.ft}ms zlib ${r.zt}ms`);
}
