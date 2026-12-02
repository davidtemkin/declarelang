# gpu/ — render=gpu's engine, in Rust

`engine/` is the engine render=gpu draws with: the host's tree, paint and scroll process,
text shaping and layout, and Vello on WebGPU, compiled to WebAssembly. The distro carries it
prebuilt in `runtime/engine/`, so nothing else needs Rust.

After a change here, `node gpu/build.mjs` rebuilds it into `runtime/engine/` and records the
digest of the source it built from; `test/gpu-engine.test.mjs` refuses an engine built from
other source. The build names any tool it is missing (rustup, wasm-bindgen-cli, wasm-opt).

The rest of the renderer is TypeScript in `runtime/src/gpu/`, built with the runtime; its
tools, notes and measurements are in `tools/internal/gpu/` (README.md there).
