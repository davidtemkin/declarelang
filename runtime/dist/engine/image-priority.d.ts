import { type Handle } from "./store.js";
/** Wait until `h` is on screen or near it, then call `start` (with whether it is on screen now,
 *  which decides its priority). Returns the cancel. */
export declare function waitNear(h: Handle, start: (onScreen: boolean) => void): () => void;
