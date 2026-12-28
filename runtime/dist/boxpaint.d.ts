import { type BoxStroke, type Gradient, type Radius, type Shadow } from "./value.js";
/** The box's retained paint state — the shape both surfaces keep. The solid
 *  fill is pre-resolved to a canvas fillStyle at set time (the R1 fast
 *  path); a gradient stays data (its geometry depends on the box). */
export interface BoxState {
    width: number;
    height: number;
    fill: string | null;
    gradient: Gradient | null;
    cornerRadius: Radius;
    stroke: BoxStroke;
    shadow: Shadow | null;
}
/** Paint `b` into `ctx` at the current transform's origin. `box` is the
 *  caller's cached Path2D for the box shape (invalidated on geometry/radius
 *  change); the possibly-rebuilt path is returned for re-caching. */
export declare function paintBox(ctx: CanvasRenderingContext2D, b: BoxState, box: Path2D | null): Path2D | null;
/** The box shape as a Path2D — a rounded rect or a plain rect. Shared by the
 *  fill/border paint and the drop-shadow paint so both trace the same outline.
 *  The corners are fitted to the box first (radiusFit — CSS's overlap rule), so
 *  a per-corner list and a uniform radius go through one path builder. */
export declare function boxShape(w: number, h: number, r: Radius): Path2D;
/** The drop shadow, CSS box-shadow semantics: cast by the border box, never
 *  painted inside it. Painted by the caller BEFORE the view's own clip, so it
 *  escapes overflow the way a CSS box-shadow does. Canvas shadow state is
 *  DEVICE-space (untransformed), so offsets scale by the walk's transform; the
 *  shape itself is drawn far off-canvas with a compensating offset so only its
 *  shadow lands. */
export declare function paintBoxShadow(ctx: CanvasRenderingContext2D, box: Path2D, sh: Shadow): void;
/** A Gradient realized against a box, per CSS `linear-gradient` geometry:
 *  the angle is compass-style (0 up, clockwise), the line is centered and
 *  sized so the first/last stops touch the box's corners, and unplaced stops
 *  space evenly between their placed neighbors (first 0, last 1), offsets
 *  monotonic. */
export declare function realizeGradient(ctx: CanvasRenderingContext2D, g: Gradient, w: number, h: number): CanvasGradient;
export declare function resolveStopOffsets(g: Gradient): number[];
/** The part of a gradient laid over `whole` that falls on `part` (both boxes in
 *  one coordinate space), as a gradient of `part`'s own — so a run of text split
 *  into several painted pieces shows ONE ramp across all of them, as the DOM's
 *  span does, instead of the whole ramp again on every piece. Linear: each stop
 *  re-projected onto the piece's own gradient line, clipped to 0…1 with the
 *  colour interpolated at the cut. Radial and conic: the centre moved into the
 *  piece's box, and the radial reach rescaled to its farthest corner. */
export declare function sliceGradient(g: Gradient, whole: {
    x: number;
    y: number;
    w: number;
    h: number;
}, part: {
    x: number;
    y: number;
    w: number;
    h: number;
}): Gradient;
/** The conservative pixel bounds of the box paint — the box plus its
 *  shadow's reach (offset + blur) — what sizes the DOM backend's per-view
 *  raster (the drawing-bounds discipline, applied to decoration). */
export declare function boxBounds(b: BoxState): {
    x: number;
    y: number;
    w: number;
    h: number;
};
