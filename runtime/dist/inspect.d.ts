export { explainHit, explainKey, find, ambiguity } from "./bridge-core.js";
export { explain } from "./engine/bridge.js";
export { clock } from "./driven-clock.js";
/** The kernel cells the rule computing `node`'s `attr` read on its last run (none: no rule computes it). */
export declare function ruleReads(node: object, attr: string): number[];
