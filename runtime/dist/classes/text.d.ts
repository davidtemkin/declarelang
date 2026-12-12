import { type Handle } from "../engine/store.js";
/** The CSS font of `h`'s face (tracked). */
export declare function fontOf(h: Handle): string;
/** How far apart its lines are: its `lineHeight` (a multiple of its size), else its font's. */
export declare function lineAdvance(h: Handle, font?: string): number;
export declare const Text: import("../engine/describe.js").ClassDesc;
