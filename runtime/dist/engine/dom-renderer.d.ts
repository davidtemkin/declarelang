import type { Renderer, Handle } from "./renderer.js";
import type { InputSink, InputWants } from "../backend.js";
type Sinked = {
    sink: InputSink;
    wants: InputWants;
};
export interface DomRenderer extends Renderer {
    platformFocus?: (h: Handle) => boolean;
    platformPress?: (h: Handle) => boolean | null;
    resolveInput?: (h: Handle) => Sinked | null;
    rewrite?: (h: Handle) => void;
}
export declare function domRenderer(): DomRenderer;
export {};
