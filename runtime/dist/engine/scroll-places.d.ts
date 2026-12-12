import { type Handle } from "./store.js";
export type ScrollPlaces = Record<string, number | [number, number]>;
export interface Place {
    s?: number;
    v?: ScrollPlaces;
}
/** Every shown scrolling pane under `root` that is off its origin: path → y, or [x, y]. */
export declare function scrollPlaces(root: Handle): ScrollPlaces;
/** Land `place` once the traversal's settle closes. A pane the place leaves out goes to its top. */
export declare function holdScrollPlaces(root: Handle, place: Place, rootTo: ((y: number) => number) | null): void;
export declare function dropScrollPlaces(root: Handle): void;
