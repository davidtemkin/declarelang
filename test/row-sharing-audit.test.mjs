// Rows that share a rule show what each row's own rule would answer. A list's rows share a rule
// while what it reads is alike (engine/plans.ts); a row that shows another row's answer is wrong
// with no error. Here every program in the corpus is started with the share audit on
// (DECLARE_SHARE=audit: after each settle, each shared rule is worked out again for every row that
// follows it and compared with what that row was given), in two processes, one program after
// another in each, as the corpus test runs them — a cell a discarded program leaves behind is part
// of what is checked. Any difference fails, naming the row and the attribute.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";

const RUNNER = fileURLToPath(new URL("./row-sharing-audit-run.mjs", import.meta.url));
// (each shard run twice: as headless runs by default, and as the page runs — DECLARE_HEADLESS=page,
// views marked buildWhenShown waiting until shown, their formulas with them — so the paths only a
// page takes are checked too)
const run = (shard, page) => new Promise((done, fail) => {
  const p = spawn(process.execPath, [RUNNER, String(shard)], { env: { ...process.env, DECLARE_SHARE: "audit", DECLARE_HEADLESS: page ? "page" : "" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", () => { });
  p.on("error", fail);
  p.on("close", (code) => code === 0 ? done(out) : fail(new Error(`shard ${shard} exited ${code}: ${out.slice(-400)}`)));
});

await test("every program's rows show their own answers where they share a rule (the share audit finds nothing)", async () => {
  const outs = await Promise.all([run(0, false), run(1, false), run(0, true), run(1, true)]);
  const found = outs.flatMap((o) => o.split("\n").filter((l) => l.startsWith("FOUND ")));
  const ran = outs.reduce((n, o) => n + Number(/^RAN (\d+)/m.exec(o)?.[1] ?? 0), 0);
  assert.ok(ran > 200, `the corpus ran (${ran} programs, both ways)`);
  assert.deepEqual(found, [], found.join("\n"));
});

summarize("row-sharing-audit");
