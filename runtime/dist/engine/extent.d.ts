import { type Handle } from "./store.js";
/** View's own rule: on each axis the program leaves alone, a view with children is as large as
 *  they are. */
export declare function bindAutoExtent(h: Handle): void;
/** `h`'s extent rule on `axis`, where its size there is its children's (true: bound). Not a size the
 *  program sets, nor one its parent's layout gives it (a run it flexes in, a box) — given back later
 *  (place-pass.ts releaseSlot), it is bound then. */
export declare function bindAxis(h: Handle, axis: "width" | "height"): boolean;
export declare function ownHeight(h: Handle, measure: (h: Handle) => number): void;
export declare function readKids(h: Handle): readonly Handle[];
/** What reads `h`'s children reads them again — a layout's pass over them — though the list is as it was. */
export declare function kidsAsked(h: Handle): void;
/** `h`'s children changed: its extent rules read the new ones, and its list's readers run again. */
export declare function kidsChanged(h: Handle): void;
/** `h`'s run turned onto its other axis: which of its sizes its flexing children fill is the other one. */
export declare function runTurned(h: Handle): void;
/** `h`'s extent rule for `size`, or -1. */
export declare function extentRule(h: Handle, size: string): number;
/** The program wrote `h`'s `axis` itself: its size there is the program's now, not its children's
 *  (main's: a direct write displaces the yielding derive). */
export declare function dropAxis(h: Handle, axis: "width" | "height"): void;
export declare const axisAssigned: (h: Handle, axis: "width" | "height") => boolean;
/** Drop `h`'s extent rules (its discard). */
export declare function forgetExtent(h: Handle): void;
type Box = {
    x: number;
    y: number;
    width: number;
    height: number;
};
/** The box `c` is held at, while it is. */
export declare const homeOf: (c: Handle) => Box | undefined;
/** Hold `c` at `box` in its parent's size (null: let it go). */
export declare function holdHome(c: Handle, box: Box | null): void;
export {};
