import { type Handle } from "./store.js";
/** `h` is a mask's stencil now: its drawing records whether or not it is seen. */
export declare function markStencil(h: Handle): void;
export declare function bindDraw(h: Handle): void;
