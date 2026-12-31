import type { EditableSpec } from "./backend.js";
import { type Fill } from "./value.js";
type Field = HTMLInputElement | HTMLTextAreaElement;
/** The placeholder's color: a style only a sheet can say, so one rule reads it from the field. */
export declare function applyPlaceholderColor(el: Field, color: number | null | undefined): void;
export declare class EditBox {
    private readonly holder;
    private readonly moving;
    private readonly pointerOff;
    el: Field | null;
    spec: EditableSpec | null;
    /** `holder`: the view's element the field fills. `moving`: a move of the view in progress (a
     *  blur it causes is not the person leaving). `pointerOff`: the view takes no pointer. */
    constructor(holder: HTMLElement, moving: () => boolean, pointerOff: () => boolean);
    /** The field as `spec` says (null: no field). `fill`: the view's fill (the platform's own chrome
     *  in the field follows its lightness). */
    set(spec: EditableSpec | null, fill: Fill): void;
    private make;
    /** Text applied as one undoable edit (a change `admit` refused after it landed goes back). */
    text(t: string): void;
    /** The caret or a selection. A collapsed one at either end brings that end into view. */
    select(start: number, end: number): void;
    /** The character offset where a press at (x, y) in the holder's frame would put the caret: the
     *  platform's own answer, which knows the field's text layout, wrapping and scroll. -1: none. */
    offsetAt(x: number, y: number): number;
    /** The field takes the platform's focus (the caret), or gives it up. */
    activate(on: boolean): void;
    /** The view's fill changed: the platform's own chrome in the field follows. */
    fill(f: Fill): void;
    /** The view's pointer setting changed. */
    pointer(off: boolean): void;
}
/** Perceived lightness of a solid color, 0 (black) → 1 (white): sRGB relative luminance. */
export declare function luminanceOf(c: number): number;
/** The character offset in `el` at (x, y) in `holder`'s frame, by the platform's caret-at-point
 *  (caretPositionFromPoint, or WebKit's caretRangeFromPoint): -1 when it lands elsewhere or the
 *  platform has neither. */
export declare function textOffsetAtPoint(el: HTMLInputElement | HTMLTextAreaElement | null, holder: HTMLElement, x: number, y: number): number;
export {};
