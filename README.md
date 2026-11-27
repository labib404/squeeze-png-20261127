# squeeze-png-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/labib404/squeeze-png-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/labib404/squeeze-png-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG squeezer for 1280 × 720 screenshots, in plain JavaScript on Node 22 with no dependencies: it rewrites
each stored PNG as the smallest file it finds, every pixel's four channels decoding back exactly.

## How it works

1. **Colour form.** The image is analysed once: at most 256 colours becomes a palette (transparent entries first, so
   tRNS stays short); all-grey becomes grey or grey + alpha; a single fully transparent colour no opaque pixel uses
   becomes a tRNS key instead of an alpha channel; otherwise RGB or RGBA (`src/forms.js`).
2. **Filters.** Each form is filtered unfiltered and by a per-row brute-force choice (each of the five PNG filters
   compressed by zlib after the rows before it, the smallest kept); zlib -9 weighs the candidates and the smallest
   goes on.
3. **Deflate.** The winner is written by this repository's own deflate encoder (`src/deflate.js`), in the manner of
   zopfli:
   - a hash-chain match finder that also tries the distances a filtered image repeats most (one pixel back, one,
     two and three rows up, the previous match's distance), with each fixed distance's match length carried from
     one byte to the next so long runs cost O(1);
   - block splitting by estimated dynamic-block size;
   - an optimal (shortest-path) parse of each block under its own Huffman statistics, refined over several passes,
     the cheapest kept;
   - length-limited Huffman codes by package-merge and the smallest of eight run-length codings of each block
     header.
4. **Verification.** The stream must inflate to exactly the filtered data, and the finished PNG is decoded and
   compared pixel by pixel with the input. Anything short of exact falls back to the zlib file, and failing that, to
   the input itself, so no instance is ever left unanswered.

The work done is fixed by the input's size, never by the clock, so two runs write the same bytes.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
node tools/score.mjs <kit> out      # score the output against the kit's practice reference
```

On the kit's practice set it scores about 759,600, with every instance exact.

## Licence

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?ref=vzdxgx2q&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
