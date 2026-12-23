// THE BUILT FORM, by the suites that drive programs: overlays, keys, focus, forms, layout and the
// library's controls, each run again on what a build carries (built-form.mjs). What works in dev and
// not in a build shows where a program is used — a dialog opened, a list scrolled — not on its first
// screen, which was all a build had been compared on.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test, summarize } from "./harness.mjs";

const SUITES = ["overlays", "key-bindings", "key-matrix", "shortcuts", "focus-place", "forms", "library", "table",
  "tracker", "layout-facts", "layout-padding", "layout-claims", "size-branch", "size-setters", "responsive-share", "visible-rows",
  "recycled-views", "row-plan-slots", "databinding", "state-scope", "own-handlers", "theme-tokens", "text"];

const run = (suite) => new Promise((done) => {
  const p = spawn(process.execPath, ["--import", "./test/built-form.mjs", `test/${suite}.test.mjs`], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
  p.on("close", (code) => done({ suite, code, out }));
});
const queue = [...SUITES], results = [];
await Promise.all(Array.from({ length: 3 }, async () => { for (let s; (s = queue.shift()) !== undefined;) results.push(await run(s)); }));
for (const s of SUITES) {
  const r = results.find((x) => x.suite === s);
  await test(`${s}, on built programs`, () => {
    const failed = r.out.split("\n").filter((l) => l.includes("FAIL —"));
    assert.equal(r.code, 0, failed.length > 0 ? failed.join("\n") : r.out.slice(-600));
    assert.match(r.out, /[1-9]\d* passed, 0 failed/);
  });
}
summarize("built-suites");
