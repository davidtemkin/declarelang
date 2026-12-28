import { type Handle } from "./store.js";
/** `matchKey` was put (classes/view.ts). */
export declare function noteMatchKey(h: Handle): void;
/** Is this view hidden in paint, a stand-in a view flies from or to? (tests, the inspector) */
export declare function isStandInHidden(v: unknown): boolean;
/** The view inside `v` with the key, on screen first (View.matched). */
export declare function matched(v: Handle, key: unknown): unknown;
/** The one other view on screen with `v`'s key, or null (View.counterpart). */
export declare function counterpart(v: Handle): unknown;
/** Is this view flying now? (tests, the inspector) */
export declare function isFlying(v: unknown): boolean;
