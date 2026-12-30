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

// Markdown and HTMLText under WebGPU: its host lays out no document of its own, and says so, so the
// runtime gives it the document as views. (It once claimed otherwise, and rich text showed nothing.)
await test("the GPU's host is given a rich text as views, and asked for none of a flow's numbers", async () => {
  const { MacBackend } = await import("../runtime/dist/mac-backend.js");
  globalThis.requestAnimationFrame ??= () => 0;   // (the module is a worker's, and takes the worker's own as it loads)
  const { RemoteHost } = await import("../runtime/dist/gpu/remote-host.js");
  const was = globalThis.__declareMacHost;
  try {
    globalThis.__declareMacHost = { laysRichText: new RemoteHost({}, () => {}).laysRichText, commit() {} };
    const s = new MacBackend().createSurface();
    assert.equal(s.richBlocks, false);
    assert.equal(s.richMetrics(), null);
    assert.equal(s.revealRichAnchor("a-heading", -1), false, "a heading not laid out yet");
    globalThis.__declareMacHost = { commit() {} };
    assert.equal(s.richBlocks, true, "the Mac app's host lays documents out");
  } finally { globalThis.__declareMacHost = was; }
});

summarize("gpu-engine");
// (the GPU's modules, loaded above, hold a channel open as a worker's do)
process.exit(process.exitCode ?? 0);
