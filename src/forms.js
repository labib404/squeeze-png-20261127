// The lossless forms a screenshot can be written in (palette, grey, grey+alpha, RGB, RGBA, a tRNS colour key) and
// the per-row filter choices each form is tried with.
import { deflateSync } from 'node:zlib';
import { filterRow } from './png.js';

function wordsOf(rgba) {
  const at = rgba.byteOffset % 4 === 0 ? rgba : rgba.slice();
  return new Uint32Array(at.buffer, at.byteOffset, at.length >>> 2);
}

/** Whether every pixel is opaque or grey, and its colours with their counts when there are at most 256. */
export function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [];
    for (const [word, count] of counts) {
      const b = new Uint8Array(Uint32Array.of(word).buffer);
      colours.push({ r: b[0], g: b[1], b: b[2], a: b[3], word, count });
    }
    // A fixed starting order, so nothing below depends on the order pixels were met in a Map's insertion.
    colours.sort((x, y) => x.word - y.word);
  }
  return { opaque, grey, colours, u32 };
}

/** The single fully transparent value that may stand in for an alpha channel through a tRNS key, or -1. */
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return -1;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return -1;
  }
  if (key === -1) return -1;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return -1;
  }
  return key;
}

const luma = (c) => 299 * c.r + 587 * c.g + 114 * c.b;

/**
 * Palette orders. Literal Huffman codes do not care which index a colour takes, but the filters (sub, up, average,
 * paeth) do: neighbouring colours with nearby indices leave small residuals. Transparent entries go first in every
 * order so the tRNS chunk stays short.
 */
function orderPalette(colours, how, u32, width) {
  const transparent = colours.filter((c) => c.a !== 255).sort((x, y) => x.a - y.a || luma(x) - luma(y) || x.word - y.word);
  const opaque = colours.filter((c) => c.a === 255);
  let rest;
  if (how === 'count') rest = [...opaque].sort((x, y) => y.count - x.count || x.word - y.word);
  else if (how === 'luma') rest = [...opaque].sort((x, y) => luma(x) - luma(y) || x.word - y.word);
  else rest = adjacencyOrder(opaque, u32, width);
  return [...transparent, ...rest];
}

/** A chain through the colours that follows the pairs met most often side by side or one above the other. */
function adjacencyOrder(colours, u32, width) {
  if (colours.length <= 2) return [...colours].sort((x, y) => y.count - x.count || x.word - y.word);
  const id = new Map(colours.map((c, i) => [c.word, i]));
  const k = colours.length;
  const w = new Float64Array(k * k);
  const n = u32.length;
  for (let i = 1; i < n; i++) {
    const a = id.get(u32[i]);
    if (a === undefined) continue;
    const left = id.get(u32[i - 1]);
    if (left !== undefined && left !== a) {
      w[a * k + left]++;
      w[left * k + a]++;
    }
    if (i >= width) {
      const up = id.get(u32[i - width]);
      if (up !== undefined && up !== a) {
        w[a * k + up]++;
        w[up * k + a]++;
      }
    }
  }
  // Start from the most common colour and grow the chain at whichever end has the heaviest link to an unused colour.
  const used = new Uint8Array(k);
  let start = 0;
  for (let i = 1; i < k; i++) if (colours[i].count > colours[start].count) start = i;
  const chain = [start];
  used[start] = 1;
  while (chain.length < k) {
    let best = -1;
    let bestW = -1;
    let atFront = false;
    for (const [end, front] of [
      [chain[chain.length - 1], false],
      [chain[0], true],
    ]) {
      for (let j = 0; j < k; j++) {
        if (used[j]) continue;
        const v = w[end * k + j];
        if (v > bestW || (v === bestW && j < best)) {
          bestW = v;
          best = j;
          atFront = front;
        }
      }
    }
    used[best] = 1;
    if (atFront) chain.unshift(best);
    else chain.push(best);
  }
  return chain.map((i) => colours[i]);
}

function paletteForm(u32, colours, how, width) {
  const entries = orderPalette(colours, how, u32, width);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const samples = new Uint8Array(u32.length);
  for (let i = 0; i < u32.length; i++) samples[i] = index.get(u32[i]);
  return { name: `palette-${how}`, colourType: 3, bpp: 1, samples, plte, trns };
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

/** Every form worth trying for the image. */
export function formsOf(rgba, width) {
  const { opaque, grey, colours, u32 } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    // Unfiltered indices code the same under any palette order, and filtered palette data never won on these
    // screenshots, so one order (by count, the commonest colours first) is all the screen needs.
    forms.push(paletteForm(u32, colours, 'count', width));
    if (!grey) return forms;
  }
  const key = opaque ? -1 : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== -1 ? 0 : 4;
    if (key !== -1) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== -1 ? 2 : 6;
    if (key !== -1) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ name: `ct${ct}`, colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns });
  return forms;
}

function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

const LOG2 = (() => {
  const t = new Float64Array(65537);
  for (let i = 1; i < t.length; i++) t[i] = Math.log2(i);
  return t;
})();

/** Order-0 entropy (bits) of a filtered row, a cheap stand-in for how well it codes. */
function entropyOf(row, hist) {
  hist.fill(0);
  for (let i = 0; i < row.length; i++) hist[row[i]]++;
  let bits = 0;
  const n = row.length;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c) bits += c * (LOG2[n] - LOG2[c]);
  }
  return bits;
}

/**
 * The filtered raw data of `form` by `choice`: a fixed filter 0..4 for every row, or a per-row choice by 'minsum',
 * 'entropy' or 'brute' (each of the five filters compressed by zlib after the data already written, smallest kept).
 */
export function filtered(form, width, height, choice, bruteLevel = 4, bruteContext = 32768) {
  const { samples, bpp } = form;
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, (_, t) => {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    return row;
  });
  const hist = new Uint32Array(256);
  const types = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      types[y] = choice;
      continue;
    }
    let type = 0;
    let best = Infinity;
    const before = raw.subarray(Math.max(0, at - bruteContext), at);
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'entropy') cost = entropyOf(trial[t].subarray(1), hist);
      else cost = deflateSync(trial[t], before.length === 0 ? { level: bruteLevel, memLevel: 9 } : { level: bruteLevel, memLevel: 9, dictionary: before }).length;
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trial[type], at);
    types[y] = type;
  }
  return raw;
}
