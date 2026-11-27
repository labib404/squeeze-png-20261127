// Squeeze: writes every instance's screenshot (/input/<id>/image.png, a stored PNG) again as the smallest lossless
// PNG this program finds (/output/<id>/image.png). Deterministic: no clock, no randomness, no environment beyond the
// input and output directories.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPng } from './src/png.js';
import { squeeze } from './src/squeeze.js';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const verbose = process.env.SQUEEZE_VERBOSE === '1';

for (const id of readdirSync(I).sort()) {
  const input = readFileSync(join(I, id, 'image.png'));
  const { width, height, rgba } = readPng(input);
  let file: Uint8Array;
  try {
    file = squeeze(rgba, width, height, verbose ? (m: string) => console.error(`${id} ${m}`) : () => {});
  } catch (e) {
    // Never leave an instance unanswered: the stored input is itself a valid, exact answer.
    console.error(`${id}: ${(e as Error).message}; writing the input unchanged`);
    file = input;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), file);
}
