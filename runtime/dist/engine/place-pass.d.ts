import { type Handle } from "./store.js";
interface Box {
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    vis?: boolean;
    stretch?: {
        w?: number;
        h?: number;
    };
}
interface Arrangement {
    boxes: Box[];
    contentWidth?: number | null;
    contentHeight?: number | null;
}
/** The children `h`'s layout lays: its views, but for one that opts out (`ignoreLayout`). */
export declare function laidOf(h: Handle): Handle[];
/** Arrange `h`'s children by the layout member `m`'s place(), as a rule of `h`'s. */
export declare function bindPlacePass(h: Handle, m: Handle): void;
export declare function slotTaker(c: Handle, slot: string): {
    rule: number;
    how: "stretched" | "sized";
} | undefined;
/** Did `h`'s pass give its child `c` its `slot` at its last run? */
export declare const passGave: (h: Handle, c: Handle, slot: string) => boolean;
/** Views whose arrangement a script stopped (`layout = null` at run time: layout.ts cancelLayout):
 *  their passes run no more. */
export declare const LAYOUT_OFF: Set<number>;
export declare function refuseNoContentLength(h: Handle, m: Handle, size: "width" | "height", how: string): void;
/** place()'s answer, in its one shape. */
export declare function arrange(m: Handle): Arrangement;
export declare function placeHeld(c: Handle, slot: string): boolean;
export declare function setPlaceHeld(c: Handle, slot: string, on: boolean): void;
/** May the layout write `c`'s `slot`? Not where the child's program computes it; where a yielding
 *  rule does (a measure, a size from its own children), that rule gives way, once. */
export declare function mayPlace(h: Handle, m: Handle, c: Handle, slot: string, how?: "stretched" | "sized"): boolean;
/** A yielding rule installed on `c`'s `slot` after a layout took it (a view built as it is shown, its
 *  measure made after its layout placed it): it gives way at once, held as the take holds the ones it
 *  found — the layout's value stands (true: held). */
export declare function holdIfTaken(c: Handle, slot: string, rule: number): boolean;
/** Has a layout taken `c`'s `slot`? */
export declare function slotTaken(c: Handle, slot: string): boolean;
export declare function onSlotTaken(f: (c: Handle, slot: string) => void): void;
/** A layout takes `c`'s `slot` (a run's flexed size, a stretch, a place() box): false where the
 *  child's program computes it; where a yielding rule does — its own measure, its size from its
 *  children — that rule gives way, once, as it would to the program's own write. */
export declare function takeSlot(c: Handle, slot: string, how?: "stretched" | "sized"): boolean;
/** A layout gives `c`'s `slot` back: what it took the place of computes it again (true: something
 *  did). */
export declare function releaseSlot(c: Handle, slot: string): boolean;
/** Is `c`'s size on `size` left to its content: no size its program states, only its own measure
 *  (a yielding rule), or this layout's stretch. */
export declare function sizedByContent(c: Handle, size: "width" | "height"): boolean;
export {};
