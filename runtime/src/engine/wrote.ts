// engine/wrote — what a program has written on a view itself.
//
// An attribute a script assigns (objects.ts: a handler's `this.width = 40`, creation props) is the
// program's word on that view from then on. (A State's is, while it is applied: setter.ts programSet.) Several parts
// of the engine ask: a Text measures only a width nobody set, a size from children yields to one, a
// windowed row whose height was written keeps it, the tools say where a value came from.
//
//   WROTE[h]   the attributes written on `h` (undefined: none)
//
// TOUCHED ROWS. A windowed list (window.ts) arms each row it builds; a write anywhere inside an
// armed row marks it touched: it holds state its record cannot rebuild, and the window keeps it.

import { parentOf, onForget, type Handle } from "./store.js";

const WROTE: (Set<string> | undefined)[] = [];
const ARMED = new Set<Handle>();
const TOUCHED = new Set<Handle>();
onForget((h) => { WROTE[h] = undefined; if (ARMED.size > 0) { ARMED.delete(h); TOUCHED.delete(h); } });

/** The program wrote `h`'s `attr`. */
export function scriptWrote(h: Handle, attr: string): void {
  (WROTE[h] ??= new Set()).add(attr);
  touched(h);
}
/** Something the program did changed `h`: an armed row it is in is touched. */
export function touched(h: Handle): void {
  if (ARMED.size > 0) for (let x = h; x >= 0; x = parentOf[x]) if (ARMED.has(x)) TOUCHED.add(x);
}
/** Has the program written `h`'s `attr`? */
export function wroteByScript(h: Handle, attr: string): boolean { return WROTE[h]?.has(attr) === true; }

/** Arm `row` (afresh: a row pointed at another record starts untouched). */
export function armRow(row: Handle): void { ARMED.add(row); TOUCHED.delete(row); }
/** Has anything in `row` been written since it was armed? */
export const rowTouched = (row: Handle): boolean => TOUCHED.has(row);
