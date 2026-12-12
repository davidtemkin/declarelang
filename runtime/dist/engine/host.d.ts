import type { Renderer } from "./renderer.js";
import { type Handle } from "./store.js";
/** The renderer of the program being built or run. */
export declare let RD: Renderer;
export declare function rendererPresent(): boolean;
export declare function useRenderer(r: Renderer): void;
/** Does `h` have a surface to write to? */
export declare function shown(h: Handle): boolean;
export declare function whenShown(f: (h: Handle) => void): void;
export declare function justShown(h: Handle): void;
