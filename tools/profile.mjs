// Development probe: time each stage of the pipeline on chosen instances under given deflate options.
// node tools/profile.mjs <kit>/practice <ids,comma> <choice> <chain> <iterations> <exact> [maxPairs] [bruteLevel]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { readPng } from '../src/png.js';
import { formsOf, filtered } from '../src/forms.js';
import { zlibCompress, findMatches } from '../src/deflate.js';

const [practice, ids, choiceArg, chain, iterations, exact, maxPairs = '8', bruteLevel = '4', ctx = '32768', nice = '258'] = process.argv.slice(2);
const choice = /^\d$/.test(choiceArg) ? Number(choiceArg) : choiceArg;
for (const id of ids.split(',')) {
  const { width, height, rgba } = readPng(readFileSync(join(practice, 'input', id, 'image.png')));
  const forms = formsOf(rgba, width);
  const form = forms[forms.length - 1];
  let t = performance.now();
  const raw = filtered(form, width, height, choice, Number(bruteLevel), Number(ctx));
  const tf = performance.now() - t;
  t = performance.now();
  const z9 = deflateSync(raw, { level: 9, memLevel: 9 }).length;
  const tz = performance.now() - t;
  t = performance.now();
  const s = width * form.bpp + 1;
  const m = findMatches(raw, { chain: Number(chain), maxPairs: Number(maxPairs), nice: Number(nice), hash4: process.env.H4 === '1', rowDists: [form.bpp, s, 2 * s, 3 * s] });
  const tm = performance.now() - t;
  t = performance.now();
  const z = zlibCompress(raw, { iterations: Number(iterations), exact: Number(exact), matches: m }).length;
  const tp = performance.now() - t;
  console.log(`${id} ${form.name}/${choice} filter ${Math.round(tf)} zlib9 ${z9} (${Math.round(tz)}) mine ${z} match ${Math.round(tm)} parse ${Math.round(tp)}`);
}
