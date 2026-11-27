// A deflate encoder that spends its time on size: a cached hash-chain match finder, block splitting by estimated
// cost, an iterated optimal parse of each block under its own Huffman statistics (in the manner of zopfli), and
// length-limited Huffman codes by package-merge. Deterministic: it reads nothing but its input and its options.
import { adler32 } from './png.js';

const WINDOW = 32768;
const MAX_MATCH = 258;
const MIN_MATCH = 3;

// Length 3..258 -> symbol 257..285 with its extra bits; distance code tables.
const LEN_SYM = new Uint16Array(259);
const LEN_EXTRA = new Uint8Array(259);
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
for (let s = 0; s < 29; s++) {
  const top = s === 28 ? 258 : s === 27 ? 257 : LEN_BASE[s + 1] - 1;
  for (let l = LEN_BASE[s]; l <= top; l++) {
    LEN_SYM[l] = 257 + s;
    LEN_EXTRA[l] = LEN_BITS[s];
  }
}
const BUCKET_END = new Uint8Array(259);
for (let s = 0; s < 28; s++) BUCKET_END[LEN_BASE[s + 1] - 1] = 1;
BUCKET_END[258] = 1;
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_BITS = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const DIST_CODE = new Uint8Array(WINDOW + 1);
for (let c = 0; c < 30; c++) {
  const top = c === 29 ? WINDOW : DIST_BASE[c + 1] - 1;
  for (let d = DIST_BASE[c]; d <= top; d++) DIST_CODE[d] = c;
}

// ---------------------------------------------------------------------------------------------------------------
// Match finding: for every position, the matches that are longer than every nearer one (each length's nearest
// distance), found once and reused by every parse.

/**
 * @returns {{off: Uint32Array, len: Uint16Array, dist: Uint16Array}} the matches of position i are
 *   len/dist[off[i] .. off[i+1]), lengths increasing.
 */
export function findMatches(data, { chain = 64, maxPairs = 8, rowDists = [], shortcutDist = 0, nice = 258, hash4 = false } = {}) {
  const n = data.length;
  const extra = [...new Set([1, ...rowDists])].filter((d) => d > 0 && d <= WINDOW).sort((a, b) => a - b);
  const run = new Int32Array(extra.length);
  const candLen = new Int32Array(chain + extra.length + 4);
  const candDist = new Int32Array(chain + extra.length + 4);
  const HBITS = 16;
  const HSIZE = 1 << HBITS;
  const head = new Int32Array(HSIZE).fill(-1);
  const prev = new Int32Array(WINDOW);
  const off = new Uint32Array(n + 1);
  let cap = Math.max(1024, n * 2);
  let lens = new Uint16Array(cap);
  let dists = new Uint16Array(cap);
  let count = 0;
  let lastLen = 0;
  let lastDist = 0;
  // Four bytes hashed where asked (pixel data of three or four channels), so a chain holds fewer false leads.
  const hashAt = hash4
    ? (i) => Math.imul(data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | ((i + 3 < n ? data[i + 3] : 0) << 24), 0x9e3779b1) >>> (32 - HBITS)
    : (i) => Math.imul((data[i] << 16) | (data[i + 1] << 8) | data[i + 2], 0x9e3779b1) >>> (32 - HBITS);
  for (let i = 0; i < n; i++) {
    off[i] = count;
    if (count + maxPairs + 1 > cap) {
      cap = Math.ceil(cap * 1.5) + maxPairs;
      const nl = new Uint16Array(cap);
      nl.set(lens.subarray(0, count));
      lens = nl;
      const nd = new Uint16Array(cap);
      nd.set(dists.subarray(0, count));
      dists = nd;
    }
    if (i + MIN_MATCH > n) {
      lastLen = 0;
      continue;
    }
    const limit = Math.min(MAX_MATCH, n - i);
    const h = hashAt(i);
    // Inside a long repetition: the previous position's distance still matches the whole way.
    if (lastLen === MAX_MATCH && lastDist <= shortcutDist && limit === MAX_MATCH && data[i + MAX_MATCH - 1] === data[i + MAX_MATCH - 1 - lastDist]) {
      lens[count] = MAX_MATCH;
      dists[count] = lastDist;
      count++;
      prev[i & (WINDOW - 1)] = head[h];
      head[h] = i;
      continue;
    }
    // Candidates: the previous match's distance and the rows above (what a filtered image repeats most), then the
    // hash chain, nearest first. Every candidate longer than all nearer ones is kept.
    let nc = 0;
    let best = MIN_MATCH - 1;
    const tryAt = (d) => {
      const c = i - d;
      if (c < 0 || data[c + best] !== data[i + best]) return;
      let l = 0;
      while (l < limit && data[c + l] === data[i + l]) l++;
      if (l >= MIN_MATCH) {
        candLen[nc] = l;
        candDist[nc] = d;
        nc++;
      }
    };
    // The fixed distances: a match at (i, d) is at least the one at (i - 1, d) less a byte, so runs cost O(1).
    let lastSeen = false;
    for (let k = 0; k < extra.length; k++) {
      const d = extra[k];
      if (d === lastDist) lastSeen = true;
      const c = i - d;
      if (c < 0) {
        run[k] = 0;
        continue;
      }
      let l = run[k] > 1 ? Math.min(run[k] - 1, limit) : 0;
      while (l < limit && data[c + l] === data[i + l]) l++;
      run[k] = l;
      if (l >= MIN_MATCH) {
        candLen[nc] = l;
        candDist[nc] = d;
        nc++;
      }
    }
    if (lastDist > 0 && !lastSeen) tryAt(lastDist);
    let quick = 0;
    for (let k = 0; k < nc; k++) if (candLen[k] > quick) quick = candLen[k];
    let cand = head[h];
    let steps = quick >= limit ? 0 : chain;
    while (cand >= 0 && i - cand <= WINDOW && steps-- > 0) {
      if (data[cand + best] === data[i + best] && data[cand] === data[i] && data[cand + 1] === data[i + 1]) {
        let l = 0;
        while (l < limit && data[cand + l] === data[i + l]) l++;
        if (l > best) {
          best = l;
          candLen[nc] = l;
          candDist[nc] = i - cand;
          nc++;
          if (l >= limit || l >= nice) break;
        }
      }
      const next = prev[cand & (WINDOW - 1)];
      if (next >= cand) break;
      cand = next;
    }
    // Sort by distance (insertion sort of a short list), then keep the strictly lengthening ones.
    for (let a = 1; a < nc; a++) {
      const L = candLen[a];
      const D = candDist[a];
      let b = a - 1;
      while (b >= 0 && candDist[b] > D) {
        candLen[b + 1] = candLen[b];
        candDist[b + 1] = candDist[b];
        b--;
      }
      candLen[b + 1] = L;
      candDist[b + 1] = D;
    }
    let pairs = 0;
    let top = MIN_MATCH - 1;
    for (let k = 0; k < nc; k++) {
      const L = candLen[k];
      if (L <= top || candDist[k] === (pairs > 0 ? dists[count - 1] : -1)) continue;
      top = L;
      if (pairs === maxPairs) {
        lens[count - 1] = L;
        dists[count - 1] = candDist[k];
      } else {
        lens[count] = L;
        dists[count] = candDist[k];
        count++;
        pairs++;
      }
    }
    lastLen = 0;
    if (pairs > 0) {
      lastLen = lens[count - 1];
      lastDist = dists[count - 1];
    }
    prev[i & (WINDOW - 1)] = head[h];
    head[h] = i;
  }
  off[n] = count;
  return { off, len: lens, dist: dists };
}

// ---------------------------------------------------------------------------------------------------------------
// Huffman code lengths, limited to maxBits, by package-merge.

export function codeLengths(freqs, maxBits) {
  const n = freqs.length;
  const lengths = new Uint8Array(n);
  const leaves = [];
  for (let s = 0; s < n; s++) if (freqs[s] > 0) leaves.push({ w: freqs[s], sym: s, a: null, b: null });
  if (leaves.length === 0) return lengths;
  if (leaves.length === 1) {
    lengths[leaves[0].sym] = 1;
    return lengths;
  }
  leaves.sort((x, y) => x.w - y.w || x.sym - y.sym);
  let list = leaves;
  for (let level = 1; level < maxBits; level++) {
    const pkgs = [];
    for (let j = 0; j + 1 < list.length; j += 2) pkgs.push({ w: list[j].w + list[j + 1].w, sym: -1, a: list[j], b: list[j + 1] });
    const merged = [];
    let p = 0;
    let q = 0;
    while (p < leaves.length || q < pkgs.length) {
      if (q >= pkgs.length || (p < leaves.length && leaves[p].w <= pkgs[q].w)) merged.push(leaves[p++]);
      else merged.push(pkgs[q++]);
    }
    list = merged;
  }
  const take = 2 * leaves.length - 2;
  const stack = [];
  for (let j = 0; j < take; j++) stack.push(list[j]);
  while (stack.length) {
    const it = stack.pop();
    if (it.sym >= 0) lengths[it.sym]++;
    else {
      stack.push(it.a);
      stack.push(it.b);
    }
  }
  return lengths;
}

function canonicalCodes(lengths) {
  const maxBits = 16;
  const blCount = new Uint16Array(maxBits + 1);
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) blCount[lengths[i]]++;
  const next = new Uint32Array(maxBits + 1);
  let code = 0;
  for (let b = 1; b <= maxBits; b++) {
    code = (code + blCount[b - 1]) << 1;
    next[b] = code;
  }
  const codes = new Uint32Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (!l) continue;
    let c = next[l]++;
    let r = 0;
    for (let k = 0; k < l; k++) {
      r = (r << 1) | (c & 1);
      c >>>= 1;
    }
    codes[i] = r;
  }
  return codes;
}

// ---------------------------------------------------------------------------------------------------------------
// Block headers: the code-length sequence of a dynamic block, run-length coded with symbols 16, 17 and 18.

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** The run-length coding of the lengths: an array of [symbol, extra value] pairs. */
function rleLengths(all, use16, use17, use18) {
  const out = [];
  let i = 0;
  while (i < all.length) {
    const v = all[i];
    let run = 1;
    while (i + run < all.length && all[i + run] === v) run++;
    let left = run;
    if (v === 0) {
      while (left >= 11 && use18) {
        const r = Math.min(138, left);
        out.push(18, r - 11);
        left -= r;
      }
      while (left >= 3 && use17) {
        const r = Math.min(10, left);
        out.push(17, r - 3);
        left -= r;
      }
    } else if (use16 && left >= 4) {
      out.push(v, 0);
      left--;
      while (left >= 3) {
        const r = Math.min(6, left);
        out.push(16, r - 3);
        left -= r;
      }
    }
    while (left > 0) {
      out.push(v, 0);
      left--;
    }
    i += run;
  }
  return out;
}

const RLE_EXTRA = { 16: 2, 17: 3, 18: 7 };

/** The smallest dynamic header for these code lengths: its bit count and what writing it needs. */
function bestHeader(litLens, distLens) {
  let hlit = 286;
  while (hlit > 257 && litLens[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLens[hdist - 1] === 0) hdist--;
  const all = new Uint8Array(hlit + hdist);
  all.set(litLens.subarray(0, hlit), 0);
  all.set(distLens.subarray(0, hdist), hlit);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const rle = rleLengths(all, mask & 1, mask & 2, mask & 4);
    const freq = new Uint32Array(19);
    for (let k = 0; k < rle.length; k += 2) freq[rle[k]]++;
    // inflate refuses an incomplete code-length code, so a lone symbol gets a partner.
    let used = 0;
    for (let s = 0; s < 19; s++) if (freq[s]) used++;
    if (used < 2) freq[freq[0] ? 1 : 0] = 1;
    const clLens = codeLengths(freq, 7);
    let hclen = 19;
    while (hclen > 4 && clLens[CL_ORDER[hclen - 1]] === 0) hclen--;
    let bits = 14 + 3 * hclen;
    for (let k = 0; k < rle.length; k += 2) bits += clLens[rle[k]] + (RLE_EXTRA[rle[k]] ?? 0);
    if (best === null || bits < best.bits) best = { bits, rle, clLens, hlit, hdist, hclen };
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// Symbol streams: lit[k] is a literal byte (dist[k] = 0) or a match length (dist[k] > 0).

function histogram(lit, dist, from, to) {
  const lf = new Uint32Array(286);
  const df = new Uint32Array(30);
  for (let k = from; k < to; k++) {
    const d = dist[k];
    if (d === 0) lf[lit[k]]++;
    else {
      lf[LEN_SYM[lit[k]]]++;
      df[DIST_CODE[d]]++;
    }
  }
  lf[256] = 1;
  return { lf, df };
}

/** The bits a dynamic block of these symbol counts takes (header included). */
function blockBits(lf, df) {
  const litLens = codeLengths(lf, 15);
  let dfUse = df;
  let any = false;
  for (let c = 0; c < 30; c++) if (df[c]) any = true;
  if (!any) {
    dfUse = new Uint32Array(30);
    dfUse[0] = 1;
  }
  const distLens = codeLengths(dfUse, 15);
  let bits = 3 + bestHeader(litLens, distLens).bits;
  for (let s = 0; s < 286; s++) if (lf[s]) bits += lf[s] * (litLens[s] + (s > 256 ? LEN_BITS[s - 257] : 0));
  if (any) for (let c = 0; c < 30; c++) if (df[c]) bits += df[c] * (distLens[c] + DIST_BITS[c]);
  return bits;
}

/** The bits of the symbols [from, to) as one block, by prefix histograms built on demand. */
function rangeBits(lit, dist, from, to) {
  const { lf, df } = histogram(lit, dist, from, to);
  return blockBits(lf, df);
}

/**
 * Split points (symbol indices) where cutting the stream into blocks of their own lowers the estimated size,
 * found recursively: each segment's best single cut from a grid of candidates, refined around the winner.
 */
function splitPoints(lit, dist, from, to, maxBlocks, minSymbols) {
  const segments = [[from, to, rangeBits(lit, dist, from, to)]];
  const cuts = [];
  const tried = new Set();
  const cache = new Map();
  while (segments.length < maxBlocks) {
    let bestGain = 0;
    let bestIdx = -1;
    let bestCut = -1;
    let bestL = 0;
    let bestR = 0;
    for (let s = 0; s < segments.length; s++) {
      const [a, b, whole] = segments[s];
      if (b - a < 2 * minSymbols || tried.has(a + ':' + b)) continue;
      const keyAB = a + ':' + b;
      let found = cache.get(keyAB);
      if (found === undefined) {
        found = bestCut1(lit, dist, a, b, minSymbols);
        cache.set(keyAB, found);
      }
      if (found === null) {
        tried.add(a + ':' + b);
        continue;
      }
      const gain = whole - found.left - found.right;
      if (gain <= 64) {
        tried.add(a + ':' + b);
        continue;
      }
      if (gain > bestGain) {
        bestGain = gain;
        bestIdx = s;
        bestCut = found.cut;
        bestL = found.left;
        bestR = found.right;
      }
    }
    if (bestIdx < 0) break;
    const [a, b] = segments[bestIdx];
    segments.splice(bestIdx, 1, [a, bestCut, bestL], [bestCut, b, bestR]);
    cuts.push(bestCut);
  }
  return cuts.sort((x, y) => x - y);
}

function bestCut1(lit, dist, a, b, minSymbols) {
  let lo = a + minSymbols;
  let hi = b - minSymbols;
  if (hi <= lo) return null;
  let best = null;
  // Three rounds of a grid search, each narrowing around the best candidate.
  for (let round = 0; round < 3 && hi > lo; round++) {
    const steps = 12;
    const step = Math.max(1, Math.floor((hi - lo) / steps));
    for (let c = lo; c <= hi; c += step) {
      const left = rangeBits(lit, dist, a, c);
      const right = rangeBits(lit, dist, c, b);
      if (best === null || left + right < best.left + best.right) best = { cut: c, left, right };
    }
    lo = Math.max(a + minSymbols, best.cut - step);
    hi = Math.min(b - minSymbols, best.cut + step);
    if (step === 1) break;
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing.

/** A greedy parse with one step of lazy matching: the first statistics the optimal parse starts from. */
function greedyParse(data, m, from, to, lit, dist, at) {
  let i = from;
  while (i < to) {
    let L = 0;
    let D = 0;
    const e = m.off[i + 1];
    if (e > m.off[i]) {
      L = Math.min(m.len[e - 1], to - i);
      D = m.dist[e - 1];
    }
    if (L >= MIN_MATCH && i + 1 < to && L < 32) {
      const e2 = m.off[i + 2];
      if (e2 > m.off[i + 1] && Math.min(m.len[e2 - 1], to - i - 1) > L + 1) L = 0;
    }
    if (L >= MIN_MATCH) {
      lit[at] = L;
      dist[at] = D;
      at++;
      i += L;
    } else {
      lit[at] = data[i];
      dist[at] = 0;
      at++;
      i++;
    }
  }
  return at;
}

/** Bit costs of each symbol under the counts of a parse; an unseen symbol costs as if seen about once. */
function costsOf(lf, df) {
  let lt = 0;
  for (let s = 0; s < 286; s++) lt += lf[s];
  let dt = 0;
  for (let c = 0; c < 30; c++) dt += df[c];
  const litCost = new Float32Array(286);
  const lg = Math.log2(lt + 1);
  for (let s = 0; s < 286; s++) litCost[s] = lf[s] ? lg - Math.log2(lf[s]) : lg + 1;
  const distCost = new Float32Array(30);
  const dg = Math.log2(dt + 1);
  for (let c = 0; c < 30; c++) distCost[c] = (df[c] ? dg - Math.log2(df[c]) : dg + 1) + DIST_BITS[c];
  const lenCost = new Float32Array(259);
  for (let l = MIN_MATCH; l <= MAX_MATCH; l++) lenCost[l] = litCost[LEN_SYM[l]] + LEN_EXTRA[l];
  return { litCost, lenCost, distCost };
}

/** The cheapest parse of data[from, to) under the costs, written as symbols at lit/dist[at..]; returns the end index. */
function optimalParse(data, m, from, to, costs, lit, dist, at, work, exact = 34) {
  const n = to - from;
  const cost = work.cost;
  const fromLen = work.fromLen;
  const fromDist = work.fromDist;
  const { litCost, lenCost, distCost } = costs;
  const mOff = m.off;
  const mLen = m.len;
  const mDist = m.dist;
  cost[0] = 0;
  cost.fill(Infinity, 1, n + 1);
  for (let j = 0; j < n; j++) {
    const c = cost[j];
    const i = from + j;
    let v = c + litCost[data[i]];
    if (v < cost[j + 1]) {
      cost[j + 1] = v;
      fromLen[j + 1] = 1;
    }
    const s = mOff[i];
    const e = mOff[i + 1];
    if (s === e) continue;
    const avail = n - j;
    let prevL = MIN_MATCH - 1;
    for (let k = s; k < e; k++) {
      let L = mLen[k];
      if (L > avail) L = avail;
      if (L <= prevL) break;
      const d = mDist[k];
      const dc = c + distCost[DIST_CODE[d]];
      if (L === MAX_MATCH && k === e - 1 && L - prevL > 8) {
        // A full-length match: its whole length is the only end worth relaxing here, beside the short ones.
        const top = Math.min(prevL + 8, L - 1);
        for (let l = prevL + 1; l <= top; l++) {
          v = dc + lenCost[l];
          if (v < cost[j + l]) {
            cost[j + l] = v;
            fromLen[j + l] = l;
            fromDist[j + l] = d;
          }
        }
        v = dc + lenCost[L];
        if (v < cost[j + L]) {
          cost[j + L] = v;
          fromLen[j + L] = L;
          fromDist[j + L] = d;
        }
        prevL = L;
        continue;
      }
      for (let l = prevL + 1; l <= L; l++) {
        // Past `exact`, only each length code's last length and the match's own end are relaxed.
        if (l > exact && l !== L && !BUCKET_END[l]) continue;
        v = dc + lenCost[l];
        if (v < cost[j + l]) {
          cost[j + l] = v;
          fromLen[j + l] = l;
          fromDist[j + l] = d;
        }
      }
      prevL = L;
    }
  }
  // Walk back from the end, then write the symbols forward.
  let j = n;
  let count = 0;
  const path = work.path;
  while (j > 0) {
    path[count++] = j;
    j -= fromLen[j];
  }
  for (let k = count - 1; k >= 0; k--) {
    const end = path[k];
    const l = fromLen[end];
    if (l === 1) {
      lit[at] = data[from + end - 1];
      dist[at] = 0;
    } else {
      lit[at] = l;
      dist[at] = fromDist[end];
    }
    at++;
  }
  return at;
}

// ---------------------------------------------------------------------------------------------------------------
// Bit output.

class Bits {
  constructor(size) {
    this.buf = new Uint8Array(size);
    this.pos = 0;
    this.acc = 0;
    this.n = 0;
  }
  put(value, bits) {
    this.acc |= value << this.n;
    this.n += bits;
    while (this.n >= 8) {
      if (this.pos >= this.buf.length) {
        const nb = new Uint8Array(this.buf.length * 2);
        nb.set(this.buf);
        this.buf = nb;
      }
      this.buf[this.pos++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.n -= 8;
    }
  }
  bytes() {
    if (this.n > 0) this.put(0, 8 - this.n);
    return this.buf.subarray(0, this.pos);
  }
}

function writeBlock(out, lit, dist, from, to, last) {
  const { lf, df } = histogram(lit, dist, from, to);
  let any = false;
  for (let c = 0; c < 30; c++) if (df[c]) any = true;
  const dfUse = any ? df : Uint32Array.from({ length: 30 }, (_, c) => (c === 0 ? 1 : 0));
  const litLens = codeLengths(lf, 15);
  const distLens = codeLengths(dfUse, 15);
  const h = bestHeader(litLens, distLens);
  const litCodes = canonicalCodes(litLens);
  const distCodes = canonicalCodes(distLens);
  const clCodes = canonicalCodes(h.clLens);
  out.put(last ? 1 : 0, 1);
  out.put(2, 2);
  out.put(h.hlit - 257, 5);
  out.put(h.hdist - 1, 5);
  out.put(h.hclen - 4, 4);
  for (let k = 0; k < h.hclen; k++) out.put(h.clLens[CL_ORDER[k]], 3);
  for (let k = 0; k < h.rle.length; k += 2) {
    const s = h.rle[k];
    out.put(clCodes[s], h.clLens[s]);
    if (s >= 16) out.put(h.rle[k + 1], RLE_EXTRA[s]);
  }
  for (let k = from; k < to; k++) {
    const d = dist[k];
    if (d === 0) {
      const b = lit[k];
      out.put(litCodes[b], litLens[b]);
    } else {
      const l = lit[k];
      const s = LEN_SYM[l];
      out.put(litCodes[s], litLens[s]);
      const eb = LEN_EXTRA[l];
      if (eb) out.put(l - LEN_BASE[s - 257], eb);
      const c = DIST_CODE[d];
      out.put(distCodes[c], distLens[c]);
      if (DIST_BITS[c]) out.put(d - DIST_BASE[c], DIST_BITS[c]);
    }
  }
  out.put(litCodes[256], litLens[256]);
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * A zlib stream of `data`. Options: chain (match search depth), iterations (optimal-parse passes per block),
 * maxBlocks and minSymbols (block splitting).
 */
export function zlibCompress(data, { chain = 64, iterations = 4, maxBlocks = 48, minSymbols = 512, matches = null, exact = 34, resplit = false } = {}) {
  const n = data.length;
  const m = matches ?? findMatches(data, { chain });
  const lit = new Uint16Array(n + 1);
  const dist = new Uint16Array(n + 1);
  // 1. A greedy parse of the whole input, and the block cuts it suggests (mapped back to byte positions).
  const count = greedyParse(data, m, 0, n, lit, dist, 0);
  const cuts = splitPoints(lit, dist, 0, count, maxBlocks, minSymbols);
  const bounds = [0];
  {
    let pos = 0;
    let k = 0;
    let c = 0;
    while (c < cuts.length) {
      while (k < cuts[c]) {
        pos += dist[k] === 0 ? 1 : lit[k];
        k++;
      }
      bounds.push(pos);
      c++;
    }
    bounds.push(n);
  }
  // 2. Each block parsed optimally, its statistics refined over several passes; the cheapest pass kept.
  const work = {
    cost: new Float64Array(n + 1),
    fromLen: new Uint16Array(n + 1),
    fromDist: new Uint16Array(n + 1),
    path: new Uint32Array(n + 1),
  };
  const outLit = new Uint16Array(n + 1);
  const outDist = new Uint16Array(n + 1);
  const tmpLit = new Uint16Array(n + 1);
  const tmpDist = new Uint16Array(n + 1);
  const blockStarts = [];
  let at = 0;
  for (let b = 0; b + 1 < bounds.length; b++) {
    const from = bounds[b];
    const to = bounds[b + 1];
    if (to <= from) continue;
    let end = greedyParse(data, m, from, to, tmpLit, tmpDist, 0);
    let bestBits = rangeBits(tmpLit, tmpDist, 0, end);
    let bestLit = tmpLit.slice(0, end);
    let bestDist = tmpDist.slice(0, end);
    let { lf, df } = histogram(tmpLit, tmpDist, 0, end);
    for (let it = 0; it < iterations; it++) {
      const costs = costsOf(lf, df);
      end = optimalParse(data, m, from, to, costs, tmpLit, tmpDist, 0, work, exact);
      const h = histogram(tmpLit, tmpDist, 0, end);
      const bits = blockBits(h.lf, h.df);
      if (bits < bestBits) {
        bestBits = bits;
        bestLit = tmpLit.slice(0, end);
        bestDist = tmpDist.slice(0, end);
      }
      lf = h.lf;
      df = h.df;
    }
    blockStarts.push(at);
    outLit.set(bestLit, at);
    outDist.set(bestDist, at);
    at += bestLit.length;
  }
  blockStarts.push(at);
  // 3. Neighbouring blocks merged where one block is cheaper than two (the statistics may have converged).
  let starts = blockStarts;
  for (let changed = true; changed && starts.length > 2; ) {
    changed = false;
    for (let k = 0; k + 2 < starts.length; k++) {
      const a = starts[k];
      const b = starts[k + 1];
      const c = starts[k + 2];
      if (rangeBits(outLit, outDist, a, c) <= rangeBits(outLit, outDist, a, b) + rangeBits(outLit, outDist, b, c)) {
        starts = [...starts.slice(0, k + 1), ...starts.slice(k + 2)];
        changed = true;
        break;
      }
    }
  }
  // 4. The final symbols split afresh (their statistics, not the greedy parse's); kept when estimated smaller.
  if (resplit && at > 2 * minSymbols) {
    const total = (list) => {
      let bits = 0;
      for (let k = 0; k + 1 < list.length; k++) bits += rangeBits(outLit, outDist, list[k], list[k + 1]);
      return bits;
    };
    const fresh = [0, ...splitPoints(outLit, outDist, 0, at, maxBlocks, minSymbols), at];
    if (total(fresh) < total(starts)) starts = fresh;
  }
  const out = new Bits(Math.max(1024, n >>> 2));
  out.put(0x78, 8);
  out.put(0xda, 8);
  for (let k = 0; k + 1 < starts.length; k++) writeBlock(out, outLit, outDist, starts[k], starts[k + 1], k + 2 === starts.length);
  if (starts.length < 2) writeBlock(out, outLit, outDist, 0, 0, true);
  const body = out.bytes();
  const z = new Uint8Array(body.length + 4);
  z.set(body);
  const a = adler32(data);
  z[body.length] = a >>> 24;
  z[body.length + 1] = (a >>> 16) & 0xff;
  z[body.length + 2] = (a >>> 8) & 0xff;
  z[body.length + 3] = a & 0xff;
  return z;
}
