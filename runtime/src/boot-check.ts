// boot-check — the headless checks a built program is held to at boot (boot-check-core.ts), over the
// engine's views (verify's rung 4).
export { engineBootCheck as bootCheck } from "./engine/bridge.js";
export type { BootCheckOptions, BootCheckRecord } from "./boot-check-core.js";
