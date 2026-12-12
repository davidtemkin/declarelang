import { type Handle } from "../engine/store.js";
/** How many waits `h` has outstanding (the profiler: what keeps a program from settling). */
export declare const waitsOfHandle: (h: Handle) => number;
export declare const Node: import("../engine/describe.js").ClassDesc;
