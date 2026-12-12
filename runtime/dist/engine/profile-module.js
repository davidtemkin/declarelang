// engine/profile-module — runtime/dist/profile.js as the headless suites see it (test/engine-hooks.mjs)
// (test/engine-resolve.mjs): everything that module exports, with recording over the engine's rules
// (engine/bridge.ts startEngineProfile).
export * from "../profile.js";
export { startEngineProfile as startProfile, stopEngineProfile as stopProfile } from "./bridge.js";
//# sourceMappingURL=profile-module.js.map