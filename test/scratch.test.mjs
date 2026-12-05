// scratch — Declare's tools write their own files in one folder beside the install
// (declare-cache/), hold its caches to a limit, and leave nothing when a run ends
// (tools/internal/scratch.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { SCRATCH_DIR, trimCacheDir } from "../tools/internal/scratch.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
console.log("scratch");

// What a tool may still say about the system's temp folder, and why. Everything
// else that writes there, or to a /tmp path, belongs in declare-cache/.
const ALLOWED = [
  ["tools/internal/scratch.mjs", "its own header names what tools must not call"],
  ["test/scratch.test.mjs", "this test's own pattern"],
  ["tools/internal/gpu/apples.mjs", "xctrace writes its ktrace files to the system temp folder; this clears them"],
  ["test/serve.test.mjs", "a folder with no declare.json above it, read, never written"],
  ["evals/harness/sandbox.mjs", "an eval's sandbox stays outside the repository, where its agent cannot read it"],
  ["evals/harness/run.mjs", "the same sandboxes, named in its usage"],
];
const WRITES_OUTSIDE = /\btmpdir\(\)|["'`]\/tmp\/|XDG_CACHE_HOME/;
const DIRS = ["server", "tools", "test", "bin", "mac-host", "apps", "browser", "evals/apps", "evals/harness", "evals/modes/bin"];
const SKIP = new Set(["node_modules", "dist", ".build", "Declare Mac.app"]);

function* sources(dir) {
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* sources(p);
    else if (/\.(m?js|cjs|ts)$/.test(n)) yield p;
  }
}

await test("Declare's tools write their own files only in declare-cache/", () => {
  const allowed = new Set(ALLOWED.map(([f]) => f));
  const found = [];
  for (const d of DIRS) for (const file of sources(join(ROOT, d))) {
    const rel = relative(ROOT, file);
    if (allowed.has(rel)) continue;
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return;
      if (WRITES_OUTSIDE.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, [], "use runDir / scratchDir / generationDir from tools/internal/scratch.mjs");
});

// launchChrome (tools/internal/chrome.mjs) puts the profile in declare-cache/, and
// removes it and the socket folder Chrome makes for it.
await test("every Chrome the tools start goes through launchChrome", () => {
  const found = [];
  for (const d of DIRS) for (const file of sources(join(ROOT, d))) {
    const rel = relative(ROOT, file);
    if (rel === "tools/internal/chrome.mjs") continue;
    const text = readFileSync(file, "utf8");
    const name = text.match(/import\s+(\w+)\s+from\s+"[^"]*puppeteer-core[^"]*"/)?.[1];
    if (name && new RegExp(`\\b${name}\\.launch\\(`).test(text)) found.push(rel);
  }
  assert.deepEqual(found, []);
});

await test("the folder sits beside the install, and git leaves it alone", () => {
  tempDir("scratch-made-");
  assert.equal(SCRATCH_DIR, join(ROOT, "declare-cache"));
  assert.match(readFileSync(join(SCRATCH_DIR, ".gitignore"), "utf8"), /^\*$/m);
});

await test("the caches are held to their limit, least recently used first; an older toolchain's entries go", () => {
  const root = tempDir("scratch-trim-");
  const KB = 1024, hour = 3600_000;
  const at = (p, ago) => { const t = new Date(Date.now() - ago); utimesSync(p, t, t); };
  const entry = (gen, name, size, ago) => { const p = join(root, "store", gen, name); writeFileSync(p, Buffer.alloc(size)); at(p, ago); return p; };
  mkdirSync(join(root, "store", "old"), { recursive: true });
  mkdirSync(join(root, "store", "new"), { recursive: true });
  const stale = entry("old", "a", 10 * KB, 2 * hour);
  const oldest = entry("new", "b", 40 * KB, 3 * hour);
  const middle = entry("new", "c", 40 * KB, 2 * hour);
  const recent = entry("new", "d", 30 * KB, 1 * hour);
  at(join(root, "store", "old"), 2 * hour);
  trimCacheDir(root, 100 * KB);
  assert.equal(existsSync(stale), false, "an older generation goes");
  assert.equal(existsSync(oldest), false, "over the limit: the least recently used goes");
  assert.equal(existsSync(middle), true, "once under 3/4 of the limit, no more go");
  assert.equal(existsSync(recent), true);
});

await test("a run's folder goes when its process ends; one killed outright goes when the next tool starts", () => {
  const script = (end) => {
    const file = join(tempDir("scratch-run-"), "run.mjs");
    writeFileSync(file, `import { runDir } from ${JSON.stringify(join(ROOT, "tools/internal/scratch.mjs"))};
console.log(runDir("scratch-probe-")); ${end}`);
    return spawnSync(process.execPath, [file], { encoding: "utf8" }).stdout.trim();
  };
  const ended = script("");
  assert.ok(ended.startsWith(join(SCRATCH_DIR, "tmp")), ended);
  assert.equal(existsSync(ended), false, "removed at exit");
  const killed = script("process.kill(process.pid, 'SIGKILL');");
  assert.equal(existsSync(killed), true, "a killed process runs no exit hook");
  script("");
  assert.equal(existsSync(killed), false, "the next run sweeps it");
});

summarize("scratch");
