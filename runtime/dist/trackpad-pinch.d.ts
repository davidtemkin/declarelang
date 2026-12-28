import type { InputSink } from "./backend.js";
/** A pause this long ends a wheel-made pinch, in ms. */
export declare const END_MS = 140;
/** One wheel event of a trackpad pinch over the view `key` claims, at the root point. */
export declare function pinchFromWheel(key: object, sink: InputSink, rootX: number, rootY: number, deltaY: number): void;
/** Safari's gesture events over the view `key` claims: `scale` and `rotation` are
 *  the gesture's own, cumulative. */
export declare function pinchFromGesture(key: object, sink: InputSink, phase: "start" | "change" | "end", scale: number, rotation: number, rootX: number, rootY: number): void;
