// tools/internal/gpu-engine.mjs — what the committed GPU engine was built from.
//
// render=gpu draws with an engine written in Rust (gpu/engine), compiled to WebAssembly.
// The distro carries it prebuilt in runtime/engine/ — engine_bg.wasm and its wasm-bindgen
// glue — so nobody needs Rust to run or build a program; gpu/build.mjs rebuilds it there and
// records in runtime/engine/engine.json the digest of the source it compiled. The freshness
// test (test/gpu-engine.test.mjs) refuses an engine whose recorded source is not the tree's.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const ENGINE_SRC = path.join(ROOT, "gpu/engine");
export const ENGINE_OUT = path.join(ROOT, "runtime/engine");

/** The engine's source files, relative to gpu/engine, sorted: everything but the build cache. */
function sourceFiles(dir = ENGINE_SRC, rel = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (rel === "" && e.name === "target") continue;
    if (e.name.startsWith(".")) continue;
    const r = rel === "" ? e.name : rel + "/" + e.name;
    if (e.isDirectory()) out.push(...sourceFiles(path.join(dir, e.name), r));
    else out.push(r);
  }
  return out.sort();
}

/** One digest over the engine's source: each file's path and bytes. */
export function engineSourceDigest() {
  const h = createHash("sha256");
  for (const f of sourceFiles()) { h.update(f + "\0"); h.update(readFileSync(path.join(ENGINE_SRC, f))); h.update("\0"); }
  return h.digest("hex");
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
