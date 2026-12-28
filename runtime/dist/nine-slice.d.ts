/** Cuts in from the top, right, bottom and left, in the image's pixels. */
export type Slices = readonly [number, number, number, number];
/** A `slice` value as the four cuts: one number for all four sides, four for top, right, bottom and
 *  left (the one-or-four pattern of padding); null when it is not set or not a number. */
export declare function slicesOf(v: unknown): Slices | null;
type DrawImage = (src: number[], dst: number[]) => void;
/** The nine parts of an image `natW` × `natH`, cut at `s`, drawn into `dx, dy, dw, dh`: each part
 *  handed to `draw(source rect, destination rect)`. Parts with no area are skipped. */
export declare function nineSlice(natW: number, natH: number, s: Slices, dx: number, dy: number, dw: number, dh: number, draw: DrawImage): void;
export {};
