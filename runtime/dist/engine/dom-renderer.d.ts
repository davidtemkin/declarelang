import type { Renderer, Handle } from "./renderer.js";
import type { InputSink, InputWants } from "../backend.js";
type Sinked = {
    sink: InputSink;
    wants: InputWants;
};
/** The looks held: RuntimeMetrics' graphics.rasterCache, for the DOM. */
export declare function lookCacheStats(): {
    entries: number;
    bytes: number;
    budgetScale: number;
    shrinks: number;
    paints: number;
    rasterized: number;
};
export interface DomRenderer extends Renderer {
    platformFocus?: (h: Handle) => boolean;
    platformPress?: (h: Handle) => boolean | null;
    resolveInput?: (h: Handle) => Sinked | null;
    rewrite?: (h: Handle) => void;
}
export declare function domRenderer(): DomRenderer;
export {};
