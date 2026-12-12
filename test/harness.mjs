// Tiny test runner shared by unit.test.mjs and perceptual.test.mjs. No
// framework: just enough structure to name cases, catch failures, and print
// a clean pass/fail summary that sets the process exit code.
//
// TIMING (`DECLARE_TIMING=1`): every case records its wall time, each `ok` line
// carries it, and `summarize` names the slowest few. One edit here instruments
// every suite importing this file, which is why the timing lives at the HARNESS
// and not in a runner: a runner can only see a suite, and a 380-second suite
// tells you nothing about which of its seven cases spent it.
//
// Measured 2026-08-04, which is why this exists: an eleven-suite gate run took
// 7.5 minutes, of which `crawl` alone was 380s — 85% — because two of its cases
// each extract the docs app (~125s apiece). Per-suite numbers found the suite;
// only per-case numbers name the two lines. (HISTORY, not current cost: those
// two cases were removed 2026-08-05 — see crawl.test.mjs — and crawl now runs
// in seconds. The instrument they justified stays, for the next 380s case.)

let passed = 0;
let failed = 0;
const TIMING = process.env.DECLARE_TIMING === "1";
/** Per-case wall times, in completion order — the data `summarize` ranks. */
const times = [];

/** Run one named case; failures are caught and reported, not thrown. */
export async function test(name, fn) {
  const t0 = TIMING ? Date.now() : 0;
  try {
    await fn();
    passed++;
    if (TIMING) times.push({ name, ms: Date.now() - t0 });
    console.log(`  ok — ${name}${TIMING ? ` (${Date.now() - t0}ms)` : ""}`);
  } catch (err) {
    failed++;
    if (TIMING) times.push({ name, ms: Date.now() - t0 });
    // (straight to stderr: a case that captures console.error and fails before giving it back must
    // not swallow every failure after it)
    process.stderr.write(`  FAIL — ${name}${TIMING ? ` (${Date.now() - t0}ms)` : ""}\n    ${err?.stack ?? err}\n`);
  }
}

/** Print the summary for this process and set exitCode 1 on any failure. */
export function summarize(label) {
  if (TIMING && times.length > 0) {
    const total = times.reduce((s, t) => s + t.ms, 0);
    // Only cases worth acting on. A flat list of 421 timings is noise; naming the
    // outliers is the point, so anything under a quarter-second stays silent.
    const slow = [...times].sort((a, b) => b.ms - a.ms).filter((t) => t.ms >= 250).slice(0, 5);
    for (const t of slow) console.log(`  ⏱  ${(t.ms / 1000).toFixed(1)}s  ${t.name}`);
    console.log(`${label}: ${(total / 1000).toFixed(1)}s across ${times.length} case(s)`);
  }
  console.log(`${label}: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

/** A page that runs a production build's app module inline. The module exports
 *  its boot and the build's index.html calls it; the inline copy makes the same
 *  call in place, with `main` absolute — an inline page has no URL to resolve a
 *  relative one by. */
export function inlineAppPage(build) {
  const appJs = build.files.find((f) => f.name.startsWith("app.")).contents;
  const cfg = build.files.find((f) => f.name === "index.html").contents.match(/boot\((\{[^\n]*\})\);/)[1]
    .replace(/main: "[^"]*"/, 'main: "https://declare.test/app.declare"');
  // `[\w$]`: a minified name may be `$b`. A function replacement, so a `$` in
  // the config is never read as a replacement pattern.
  const booted = appJs.replace(/export\s*\{\s*([\w$]+) as default\s*\};?\s*$/, (_, fn) => `${fn}(${cfg});`);
  return `<!doctype html><div id=host></div><script type=module>${booted}</script>`;
}

// ── temporary folders ─────────────────────────────────────────────────────────
// A test that needs a folder of its own gets one here: in declare-cache/tmp/
// (tools/internal/scratch.mjs), removed when the test's process exits — passed,
// failed or thrown — or by the next tool to start if it was killed outright.
import { runDir } from "../tools/internal/scratch.mjs";

/** A fresh folder of this test's own, removed when this process exits. */
export function tempDir(prefix) {
  return runDir(prefix);
}
