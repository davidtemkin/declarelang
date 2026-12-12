// engine/inspect-module — runtime/dist/inspect.js as the headless suites see it (test/engine-hooks.mjs)
// (test/engine-resolve.mjs): everything that module exports, with `explain` answered over the
// engine's views (engine/bridge.ts).
export * from "../inspect.js";
export { explain } from "./bridge.js";
import { handleOf } from "./objects.js";
import { ruleComputing } from "./rules.js";
import { alive } from "./store.js";
import { kernel } from "../reactive.js";
/** The kernel cells the rule computing `node`'s `attr` read on its last run (none: no rule computes it). */
export function ruleReads(node, attr) {
    const h = handleOf(node), id = h >= 0 && alive(h) ? ruleComputing(h, attr) : -1;
    return id < 0 ? [] : [...kernel().deps(id)];
}
//# sourceMappingURL=inspect-module.js.map