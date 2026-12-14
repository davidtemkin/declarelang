// inspect — what a tool asks of a running program: why an attribute holds its value, what a key
// does, what a point hits, and what a rule read (engine/bridge.ts answers over the engine's views).
export { explainHit, explainKey, find, ambiguity } from "./bridge-core.js";
export { explain } from "./engine/bridge.js";
export { clock } from "./driven-clock.js";
import { handleOf } from "./engine/objects.js";
import { ruleComputing } from "./engine/rules.js";
import { alive } from "./engine/store.js";
import { kernel } from "./reactive.js";
/** The kernel cells the rule computing `node`'s `attr` read on its last run (none: no rule computes it). */
export function ruleReads(node, attr) {
    const h = handleOf(node), id = h >= 0 && alive(h) ? ruleComputing(h, attr) : -1;
    return id < 0 ? [] : [...kernel().deps(id)];
}
//# sourceMappingURL=inspect.js.map