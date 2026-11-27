// One screenshot to its smallest PNG: try the lossless forms and filter choices under zlib (fast, C), then write the
// most promising ones with this repository's own optimal-parsing deflate, and keep the smallest file that decodes
// back to the exact pixels.
import { deflateSync, inflateSync } from 'node:zlib';
import { writePng, readPng } from './png.js';
import { formsOf, filtered } from './forms.js';
import { zlibCompress, findMatches } from './deflate.js';

const chunkBytes = (form) => (form.plte ? 12 + form.plte.length : 0) + (form.trns ? 12 + form.trns.length : 0);

/** The filter choices tried for each kind of form. */
function choicesFor(form, grey) {
  // Unfiltered palette indices code the same under any palette order, so one order is enough for them; a grey
  // image's palette is its grey levels again, which the grey form already covers.
  if (form.colourType === 3) return [0];
  return [0, 'brute'];
}

/** Options for the final deflate, scaled by how much data it has to parse so the whole set stays within its wall. */
export function deflateOptions(bytes) {
  if (bytes > 2_000_000) return { chain: 128, iterations: 3, exact: 16, maxPairs: 4, nice: 258 };
  return { chain: 128, iterations: 4, exact: 24, maxPairs: 6, nice: 258 };
}

export function squeeze(rgba, width, height, log = () => {}) {
  const trials = [];
  const forms = formsOf(rgba, width);
  const grey = forms.some((f) => f.colourType === 0 || f.colourType === 4);
  for (const form of forms) {
    for (const choice of choicesFor(form, grey)) {
      const raw = filtered(form, width, height, choice, 4, 32768);
      const z = deflateSync(raw, { level: 9, memLevel: 9 });
      trials.push({ form, choice, raw, z, bytes: z.length + chunkBytes(form) });
    }
  }
  trials.sort((a, b) => a.bytes - b.bytes || 0);
  let best = trials[0];
  let bestFile = writePng(width, height, best.form.colourType, best.form.plte, best.form.trns, best.z);
  log(`zlib winner ${best.form.name}/${best.choice} ${bestFile.length}`);
  // The final deflate on the screen's winner, and on the runner-up when it is close behind.
  const finalists = [trials[0]];
  for (const t of finalists) {
    const s = width * t.form.bpp + 1;
    const opts = deflateOptions(t.raw.length);
    const matches = findMatches(t.raw, { chain: opts.chain, maxPairs: opts.maxPairs, nice: opts.nice, rowDists: [t.form.bpp, s, 2 * s, 3 * s] });
    const z = zlibCompress(t.raw, { ...opts, matches });
    // Lossless by construction, checked anyway: the stream must inflate to exactly the filtered data.
    const back = inflateSync(z);
    if (back.length !== t.raw.length || Buffer.compare(back, Buffer.from(t.raw.buffer, t.raw.byteOffset, t.raw.length)) !== 0) {
      log(`own deflate mismatch on ${t.form.name}/${t.choice}; skipped`);
      continue;
    }
    const file = writePng(width, height, t.form.colourType, t.form.plte, t.form.trns, z);
    log(`own deflate ${t.form.name}/${t.choice} ${file.length}`);
    if (file.length < bestFile.length) {
      bestFile = file;
      best = t;
    }
  }
  // The whole file read back pixel by pixel: anything short of exact falls back to the zlib winner's PNG.
  if (exact(bestFile, rgba, width, height)) return bestFile;
  log('final file did not decode exactly; falling back');
  const t = trials[0];
  return writePng(width, height, t.form.colourType, t.form.plte, t.form.trns, t.z);
}

export function exact(file, rgba, width, height) {
  try {
    const check = readPng(file);
    if (check.width !== width || check.height !== height || check.rgba.length !== rgba.length) return false;
    for (let i = 0; i < rgba.length; i++) if (check.rgba[i] !== rgba[i]) return false;
    return true;
  } catch {
    return false;
  }
}
