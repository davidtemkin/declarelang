import type { Engine } from "../../engine/engine.js";
type Op = Record<string, unknown> & {
    op: string;
};
interface DisplayList {
    ops: Op[];
}
/** The engine image handles a rastered drawing lives under: apart from images' own. */
export declare const RASTER_BASE = 1073741824;
/** Encode `list` as engine picture `id`. `box` is the area the drawing can reach (its
 *  recorded bounds, else the view's box) and `density` the device pixels per unit it is
 *  seen at — what a rastered drawing is made at. */
export declare function encodePicture(engine: Engine, id: number, list: DisplayList, box: {
    x: number;
    y: number;
    w: number;
    h: number;
}, density: number, pixelated: boolean): void;
/** Make the layers of the filtered ops recorded since the last frame — all of them together
 *  (engine.layers_end) — and let their pictures go. The host calls this before it paints. */
export declare function makeOpLayers(engine: Engine): void;
export {};
