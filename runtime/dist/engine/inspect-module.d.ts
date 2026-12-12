export * from "../inspect.js";
export { explain } from "./bridge.js";
/** The kernel cells the rule computing `node`'s `attr` read on its last run (none: no rule computes it). */
export declare function ruleReads(node: object, attr: string): number[];
