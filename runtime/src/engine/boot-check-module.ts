// engine/boot-check-module — runtime/dist/boot-check.js as a headless suite or tool sees it under
// the headless suites (test/engine-resolve.mjs): the boot check over the engine's program, with the
// object model's module left unloaded.
export { engineBootCheck as bootCheck } from "./bridge.js";
export type { BootCheckOptions, BootCheckRecord } from "../boot-check-core.js";
