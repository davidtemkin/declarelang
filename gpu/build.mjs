// gpu/build.mjs — rebuild render=gpu's engine into runtime/engine/.
//
//   engine_bg.wasm + engine.js (+ .d.ts)   the Rust engine (gpu/engine), through wasm-bindgen and wasm-opt
//   engine.json                            the digest of the source it was built from, and of the binary
//
// The distro carries the engine prebuilt (runtime/engine/), so only a change to gpu/engine needs
// this, and Rust; the rest of the renderer is TypeScript in runtime/src/gpu/, built with the
// runtime (`npm run build`). test/gpu-engine.test.mjs refuses an engine built from other source.
//
// node gpu/build.mjs   (NAMES=1 keeps the engine's function names, for a profile — not for committing)
// Needs rustup (the toolchain is pinned in engine/rust-toolchain.toml), wasm-bindgen-cli at the
// version engine/Cargo.toml names, and binaryen's wasm-opt; each missing tool is named with the
// command that installs it.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync, brotliCompressSync } from "node:zlib";
import path from "node:path";
import { ENGINE_SRC as eng, ENGINE_OUT as OUT, engineSourceDigest, sha256 } from "../tools/internal/gpu-engine.mjs";

const cargo = path.join(process.env.HOME, ".cargo/bin");
const NAMES = !!process.env.NAMES;
const env = { ...process.env, PATH: `${cargo}:${process.env.PATH}`, ...(NAMES ? { CARGO_PROFILE_RELEASE_STRIP: "none" } : {}) };
const run = (cmd, args) => execFileSync(cmd, args, { cwd: eng, env, stdio: "inherit" });

// the tools, checked before anything is built
const version = (cmd) => { try { return execFileSync(cmd, ["--version"], { env, encoding: "utf8" }).trim(); } catch { return null; } };
const bindgen = /^wasm-bindgen = "([^"]+)"/m.exec(readFileSync(path.join(eng, "Cargo.toml"), "utf8"))[1];
const missing = [];
if (version("cargo") === null) missing.push("Rust: install rustup (https://rustup.rs); it installs the pinned toolchain itself");
if (version("wasm-bindgen") !== `wasm-bindgen ${bindgen}`) missing.push(`wasm-bindgen ${bindgen}: cargo install wasm-bindgen-cli --version ${bindgen}`);
if (version("wasm-opt") === null) missing.push("wasm-opt: brew install binaryen");
if (missing.length) { console.error("gpu/build.mjs: the engine needs\n  " + missing.join("\n  ")); process.exit(1); }

const source = engineSourceDigest();
run("cargo", ["build", "-q", "--release", "--target", "wasm32-unknown-unknown"]);
run("wasm-bindgen", ["--target", "web", "--out-dir", OUT, "--out-name", "engine",
  path.join(eng, "target/wasm32-unknown-unknown/release/declare_gpu_engine.wasm")]);
const wasm = path.join(OUT, "engine_bg.wasm");
run("wasm-opt", ["-O3", ...(NAMES ? ["-g"] : []), "--enable-bulk-memory", "--enable-nontrapping-float-to-int", "--enable-sign-ext",
  "--enable-mutable-globals", "--enable-reference-types", "--enable-multivalue", wasm, "-o", wasm]);

const bytes = readFileSync(wasm);
writeFileSync(path.join(OUT, "engine.json"), JSON.stringify({
  about: "render=gpu's engine, built by gpu/build.mjs from gpu/engine. `source`: the digest of that source (tools/internal/gpu-engine.mjs); `wasm`: of engine_bg.wasm.",
  source, wasm: sha256(bytes), names: NAMES,
}, null, 2) + "\n");
console.log(`engine_bg.wasm ${(bytes.length / 1024).toFixed(0)} KB   gz ${(gzipSync(bytes, { level: 9 }).length / 1024).toFixed(0)} KB   br ${(brotliCompressSync(bytes).length / 1024).toFixed(0)} KB`);
if (NAMES) console.log("NAMES=1: a profiling engine — rebuild without it before committing (the freshness test refuses it)");
