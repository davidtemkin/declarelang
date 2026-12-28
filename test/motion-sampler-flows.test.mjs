// The motion sampler's own behavior scripts (apps/motion/tests/*.mjs), each run
// through declare-verify in a real browser: every card does what its page's
// script says, through real input. Slow (a browser per script), so it runs with
// the release set.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scripts = readdirSync(resolve(ROOT, "apps/motion/tests")).filter((f) => f.endsWith(".mjs")).sort();

for (const s of scripts) {
  await test(`motion sampler: ${s.replace(/\.mjs$/, "")} behaves`, () => {
    let out = "";
    try {
      out = execFileSync("node", [resolve(ROOT, "tools/verify.mjs"), "apps/motion/motion.declare", "--assert", `apps/motion/tests/${s}`],
        { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600000 });
    } catch (e) { out = String(e.stdout ?? "") + String(e.stderr ?? ""); }
    assert.match(out, /R5 ✓ behavior/, out.split("\n").filter((l) => /R5|expect|FAILED/.test(l)).join("\n"));
  });
}

summarize("motion-sampler-flows");
