import type { App, View } from "./view.js";
import { type RenderBackend, type Surface } from "./backend.js";
export declare class CanvasBackend implements RenderBackend {
    private readonly compositor;
    constructor();
    createSurface(): Surface;
    attachRoot(host: HTMLElement, root: Surface): void;
}
/** The pointer for a program composed into an island (feed-pointer.ts). Declared here, not
 *  re-exported, so a DOM build's stand-in for this module stands in for it too, as one module;
 *  render=gpu's worker imports feed-pointer.ts itself. */
export declare function feedPointer(app: App, island: View): () => void;
