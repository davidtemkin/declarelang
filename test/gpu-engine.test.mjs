// gpu-engine — the committed render=gpu engine is the one the tree's Rust source builds, and
// its faces are the ones fonts.json names. The distro carries the engine prebuilt
// (runtime/engine/), so nothing else would notice an engine left behind by a change to
// gpu/engine: rebuild it with `node gpu/build.mjs`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, summarize } from "./harness.mjs";
import { ENGINE_OUT, engineSourceDigest, sha256 } from "../tools/internal/gpu-engine.mjs";

const record = JSON.parse(readFileSync(path.join(ENGINE_OUT, "engine.json"), "utf8"));

await test("the engine was built from the tree's gpu/engine", () => {
  assert.equal(record.source, engineSourceDigest(), "gpu/engine changed since runtime/engine/ was built — run `node gpu/build.mjs`");
});

await test("engine_bg.wasm is the binary that build recorded, without profiling names", () => {
  assert.equal(sha256(readFileSync(path.join(ENGINE_OUT, "engine_bg.wasm"))), record.wasm, "runtime/engine/engine_bg.wasm is not the one gpu/build.mjs recorded");
  assert.equal(record.names, false, "a NAMES=1 profiling engine is committed — rebuild with `node gpu/build.mjs`");
});

await test("the faces are the ones fonts.json names", () => {
  const dir = path.join(ENGINE_OUT, "fonts");
  for (const f of JSON.parse(readFileSync(path.join(dir, "fonts.json"), "utf8")).fonts)
    assert.equal(sha256(readFileSync(path.join(dir, f.file))), f.sha256, `${f.file} is not the published file fonts.json names (${f.url})`);
});

summarize("gpu-engine");
