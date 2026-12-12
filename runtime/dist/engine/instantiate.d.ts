import type { Element, Program } from "../parser.js";
import "./all-classes.js";
import "./inspect-scope.js";
import type { RenderBackend } from "../backend.js";
export * from "../index.js";
export { deferralProblems, deferralStats } from "./deferral.js";
export { linkIslandTenant, islandProvisionsOf as islandProvisions } from "./islands.js";
export { engineBridge as bridgeFor } from "./bridge.js";
export { explain } from "./bridge.js";
/** The methods a program can call on an instance of the built-in class `name`, up its bases (its
 *  `$`-names are the runtime's own), or null: no such class — what the compiler's method table
 *  (runtime-methods.ts) is pinned against. */
export declare function runtimeMethodNames(name: string): Set<string> | null;
export declare function stats(root: object): unknown;
export declare function slotsOf(node: object): unknown;
export declare function buildProgram(program: Program): unknown;
/** A program built and mounted in `host` on `backend` (main's renderProgram), on the engine. */
export declare function renderProgram(program: Program, host: HTMLElement, backend: RenderBackend): unknown;
export declare const Node: unknown, View: unknown, App: unknown, Text: unknown, Image: unknown, Dataset: unknown, DataSource: unknown, DOMIsland: unknown, Animator: unknown, AnimatorGroup: unknown, Layout: unknown;
export declare function instantiate(input: Element | Program): unknown;
