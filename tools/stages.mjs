// Development probe: CPU time of each pipeline stage per instance, under the shipped options.
// node tools/stages.mjs <kit>/practice [ids]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { readPng } from '../src/png.js';
import { formsOf, filtered } from '../src/forms.js';
import { zlibCompress, findMatches } from '../src/deflate.js';
import { deflateOptions } from '../src/squeeze.js';

const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
const [practice, idList] = process.argv.slice(2);
const ids = idList ? idList.split(',') : ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008'];
for (const id of ids) {
  let t = cpu();
  const { width, height, rgba } = readPng(readFileSync(join(practice, 'input', id, 'image.png')));
  const forms = formsOf(rgba, width);
  const tRead = cpu() - t;
  const form = forms[forms.length - 1];
  t = cpu();
  const r0 = filtered(form, width, height, 0);
  const rb = filtered(form, width, height, 'brute', 4, 8192);
  const tFilter = cpu() - t;
  t = cpu();
  const z0 = deflateSync(r0, { level: 9, memLevel: 9 }).length;
  const zb = deflateSync(rb, { level: 9, memLevel: 9 }).length;
  const tZ = cpu() - t;
  const raw = z0 <= zb ? r0 : rb;
  const o = deflateOptions(raw.length);
  t = cpu();
  const s = width * form.bpp + 1;
  const m = findMatches(raw, { chain: o.chain, maxPairs: o.maxPairs, nice: o.nice, rowDists: [form.bpp, s, 2 * s, 3 * s] });
  const tM = cpu() - t;
  t = cpu();
  const z = zlibCompress(raw, { ...o, matches: m }).length;
  const tP = cpu() - t;
  console.log(`${id} ${form.name} read ${tRead | 0} filter ${tFilter | 0} zlib ${tZ | 0} match ${tM | 0} parse ${tP | 0}  -> ${z}`);
}
