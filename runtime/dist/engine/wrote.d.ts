import { type Handle } from "./store.js";
/** The program wrote `h`'s `attr`. */
export declare function scriptWrote(h: Handle, attr: string): void;
/** Something the program did changed `h`: an armed row it is in is touched. */
export declare function touched(h: Handle): void;
/** Has the program written `h`'s `attr`? */
export declare function wroteByScript(h: Handle, attr: string): boolean;
/** Arm `row` (afresh: a row pointed at another record starts untouched). */
export declare function armRow(row: Handle): void;
/** Has anything in `row` been written since it was armed? */
export declare const rowTouched: (row: Handle) => boolean;
