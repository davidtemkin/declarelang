// The engine's shortcuts answer as the plain path does. The engine skips work the plain path does
// every time — a view waits to be built until it is shown, a child's template is
// lowered on first use, a row's elements are cloned from a recipe (runtime/src/engine/slow.ts) — and
// each must give exactly the state the plain path gives. Here each app is run three ways, each in a
// process of its own: twice with every shortcut on (what differs between those two is the program's
// own: a random draw) and once with every shortcut off (DECLARE_SLOW=all), each on a clock the runner
// turns. Each is started and its controls pressed one by one, then every view still waiting built;
// every view's every attribute, and a digest after each press, must agree. Not in any tier: run by
// hand when a change to the engine calls for it. Each runs as the page runs (DECLARE_HEADLESS=page): a view
// marked buildWhenShown waits until shown, so the waiting is among what is compared. ALL=1 runs every program in the corpus instead of the apps
// (some forty minutes: by hand, before a release that touches the engine).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { programDirs, programFile } from "../tools/internal/program-dirs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUN = resolve(ROOT, "test/shortcuts-differential-run.mjs");
const folder = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".declare")).map((f) => resolve(dir, f)) : [];
const apps = programDirs(ROOT).map(programFile).filter((f) => relative(ROOT, f).startsWith("apps/") && !relative(ROOT, f).startsWith("apps/docs/demos"));
const files = process.env.ALL === "1" ? [...programDirs(ROOT).map(programFile), ...folder(resolve(ROOT, "apps/docs/demos")), ...folder(resolve(ROOT, "test/probe"))] : apps;

const dump = (f, slow) => new Promise((done) => {
  const p = spawn(process.execPath, [RUN, f], { env: { ...process.env, ACT: "1", DECLARE_SLOW: slow ? "all" : "", DECLARE_HEADLESS: "page" }, stdio: ["ignore", "pipe", "ignore"] });
  p.stdout.setEncoding("utf8");   // a letter can fall across two chunks
  let out = ""; p.stdout.on("data", (d) => { out += d; });
  const timer = setTimeout(() => p.kill("SIGKILL"), 300000);
  p.on("close", () => { clearTimeout(timer); done(out); });
});
const parse = (s) => { const m = new Map(); for (const l of s.split("\n")) { const i = l.indexOf("="); if (i > 0 && !l.slice(0, i).includes(".$")) m.set(l.slice(0, i), l.slice(i + 1)); } return m; };

await test(`every ${process.env.ALL === "1" ? "program" : "app"} ends in the same state with the engine's shortcuts on as with them off, started and pressed through`, async () => {
  const found = [];
  let compared = 0;
  for (const f of files) {
    const rel = relative(ROOT, f);
    const [a, a2, s] = await Promise.all([dump(f, false), dump(f, false), dump(f, true)]);
    if (a.startsWith("NOPROGRAM")) continue;
    if (a.trim() === "" || s.trim() === "") { found.push(`${rel}: gave no answer in five minutes, ${a.trim() === "" ? "fast" : "slow"}`); continue; }
    if (a.startsWith("BOOTFAIL") !== s.startsWith("BOOTFAIL")) { found.push(`${rel}: starts one way only — fast: ${a.slice(0, 100)} | slow: ${s.slice(0, 100)}`); continue; }
    if (a.startsWith("BOOTFAIL")) continue;
    compared++;
    const A = parse(a), A2 = parse(a2), S = parse(s), diffs = [];
    for (const [k, v] of A) { if (A2.get(k) !== v) continue; const sv = S.get(k); if (sv === undefined) diffs.push(`${k}: fast only`); else if (sv !== v) diffs.push(`${k}: fast ${v.slice(0, 80)} | slow ${sv.slice(0, 80)}`); }
    for (const k of S.keys()) if (!A.has(k) && !A2.has(k)) diffs.push(`${k}: slow only`);
    if (diffs.length > 0) found.push(`${rel}: ${diffs.length} differences\n    ${diffs.slice(0, 8).join("\n    ")}`);
  }
  assert.ok(compared >= Math.min(10, files.length), `programs compared: ${compared}`);
  assert.deepEqual(found, [], found.join("\n"));
});

summarize("shortcuts-differential");
