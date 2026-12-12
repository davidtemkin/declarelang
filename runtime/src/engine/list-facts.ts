// engine/list-facts — what every program may ask of a list, windowed or not: whether it windows
// (`virtualized`, and a layout standing aside for it), and the first and last records in view
// (`firstVisibleRow` / `lastVisibleRow`). A list built in full answers here, from its rows' places;
// a windowed one through its window (engine/window.ts, which ships only with a program that writes
// `virtualize`: capabilities.ts) — it registers itself as it loads.

import { tmplOf, parentOf, type Handle } from "./store.js";
import { read } from "./values.js";
import { readKids } from "./extent.js";
import { rowIndexOf } from "./replicate.js";

/** What the window answers for a list it holds (undefined: it holds none there). Tracked. */
export interface WindowFacts {
  /** does `h` window now? (undefined: no window of `h`'s has started) */
  active(h: Handle): boolean | undefined;
  /** the records in view, as its window last walked them (undefined: not windowing) */
  inView(h: Handle): [number, number] | undefined;
}
// (set from engine/window.ts as it loads, which may be before this module's own body has run in the
// import cycle: an uninitialized `var`, never reset by an initializer)
// eslint-disable-next-line no-var
var W: WindowFacts | undefined;
export function provideWindowFacts(f: WindowFacts): void { W = f; }

/** Does `h` hold a list the window places now (its layout stands aside)? Tracked. Before its window
 *  has started: whether it asks to window by a literal (no layout is bound for it at all). */
export function windowed(h: Handle): boolean {
  const a = W?.active(h);
  if (a !== undefined) return a;
  return W !== undefined && tmplOf[h]!.children.some((c) => c.rows !== undefined && c.rows.virtualize === true);
}
/** `virtualized`: does `h` hold a list that windows now? Tracked. */
export const isVirtualized = (h: Handle): boolean => W?.active(h) === true;

const num = (h: Handle, a: string): number => Number(read(h, a)) || 0;

/** `firstVisibleRow` / `lastVisibleRow`: the logical indices of the first and the last record any
 *  part of which is in the nearest scroller's viewport; -1 when none is. A windowed list's, as its
 *  window last walked them; a list built in full, read off its rows' places. Tracked. */
export function visibleRows(h: Handle): [number, number] {
  const v = W?.inView(h);
  if (v !== undefined) return v;
  const rows = readKids(h).filter((k) => k >= 0 && rowIndexOf(k) >= 0);
  if (rows.length === 0) return [-1, -1];
  let sc = -1, off = 0;
  for (let x = h; x >= 0; x = parentOf[x]) { const s = read(x, "scrolls"); if (s === "y" || s === "both") { sc = x; break; } off += num(x, "y"); }
  const viewTop = sc >= 0 ? num(sc, "scrollY") - (sc === h ? 0 : off) : 0;
  const viewBottom = viewTop + (sc >= 0 ? num(sc, "height") : Infinity);
  let first = -1, last = -1;
  for (const r of rows) {
    if (read(r, "visible") === false) continue;
    const y = num(r, "y"), ht = num(r, "height"), i = rowIndexOf(r);
    if (y < viewBottom && y + ht > viewTop) { if (first < 0 || i < first) first = i; if (i > last) last = i; }
  }
  return [first, last];
}
