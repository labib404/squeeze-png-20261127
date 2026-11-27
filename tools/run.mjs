// Runs main.ts in this process and reports CPU time (steadier than wall time on a busy machine) and peak memory.
// MAKEFUN_INPUT_DIR=... MAKEFUN_OUTPUT_DIR=... node tools/run.mjs
const t0 = process.cpuUsage();
const w0 = performance.now();
await import('../main.ts');
const t = process.cpuUsage(t0);
console.error(`cpu ${((t.user + t.system) / 1e6).toFixed(1)}s wall ${((performance.now() - w0) / 1000).toFixed(1)}s maxRSS ${Math.round(process.resourceUsage().maxRSS / 1024)}MB`);
