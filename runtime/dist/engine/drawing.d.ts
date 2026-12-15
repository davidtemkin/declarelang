import { type DisplayList } from "../draw.js";
import { type Handle } from "./store.js";
/** `h` is a mask's stencil now: its drawing records whether or not it is seen. */
export declare function markStencil(h: Handle): void;
export declare function bindDraw(h: Handle): void;
/** `h`'s drawing as it last recorded (a mask reads a stencil's, seen or not). */
export declare const drawingOf: (h: Handle) => DisplayList | null;
