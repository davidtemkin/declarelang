// test/engine-hooks.mjs — the headless suites run on the engine: a test's import of the runtime's
// index resolves to the engine's (runtime/dist/engine/instantiate.js: everything the index exports,
// with `instantiate` on the engine). Loaded with `node --import` (tools/internal/run-tests.mjs).
import { register } from "node:module";
register(new URL("./engine-resolve.mjs", import.meta.url));
