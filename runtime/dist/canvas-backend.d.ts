import { type RenderBackend, type Surface } from "./backend.js";
export declare class CanvasBackend implements RenderBackend {
    private readonly compositor;
    constructor();
    createSurface(): Surface;
    attachRoot(host: HTMLElement, root: Surface): void;
}
