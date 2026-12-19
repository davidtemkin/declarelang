// engine/list-facts — what every program may ask of a list, windowed or not: whether it windows
// (`virtualized`, and a layout standing aside for it), the first and last records in view
// (`firstVisibleRow` / `lastVisibleRow`), a record's row (`rowOfItem`, `rowOfView`), and a record
// brought into view (`scrollRowIntoView`, `scrollItemIntoView`). A list is asked by RECORD and by
// INDEX, never through a row's view: under `virtualize` a record may have no row, and a row stands
// for one record and then another. A list built in full answers here, from its rows' places;
// a windowed one through its window (engine/window.ts, which ships only with a program that writes
// `virtualize`: capabilities.ts) — it registers itself as it loads.

import { tmplOf, parentOf, type Handle } from "./store.js";
import { read } from "./values.js";
import { readKids } from "./extent.js";
import { rowIndexOf } from "./replicate.js";
import { ownRecord } from "./data.js";
import { unwrapValue } from "../data.js";

/** What the window answers for a list it holds (undefined: it holds none there). Tracked. */
export interface WindowFacts {
  /** does `h` window now? (undefined: no window of `h`'s has started) */
  active(h: Handle): boolean | undefined;
  /** the records in view, as its window last walked them (undefined: not windowing) */
  inView(h: Handle): [number, number] | undefined;
  /** the records it presents (undefined: not windowing) */
  items(h: Handle): readonly unknown[] | undefined;
  /** the record at `index` brought into view by the window's ledger, built or not (false: not windowing) */
  reveal(h: Handle, index: number, align: "start" | "nearest", smooth: boolean, inset: number): boolean;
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

/** The row of `h` that shows `item` now — the record itself (or the same value, in a list of numbers
 *  or strings) — or -1: found by what each row shows, so a view that presents two lists answers for
 *  the list the item is in. */
function rowShowing(h: Handle, item: unknown): Handle {
  const want = unwrapValue(item);
  for (const k of readKids(h)) if (k >= 0 && rowIndexOf(k) >= 0 && unwrapValue(ownRecord(k)) === want) return k;
  return -1;
}
/** `rowOfItem`: the index at which `h` presents `item`, in the list it is in, or -1. A windowed list
 *  answers from its records (a record far off has no row); any other, from the row that shows it. */
export function rowOfItem(h: Handle, item: unknown): number {
  const arr = W?.items(h);
  if (arr !== undefined) { const want = unwrapValue(item); for (let i = 0; i < arr.length; i++) if (unwrapValue(arr[i]) === want) return i; }
  const row = rowShowing(h, item);
  return row >= 0 ? rowIndexOf(row) : -1;
}
/** `item` brought into view (scrollItemIntoView): a windowed list by its index there; any other, by
 *  the row that shows it — never by an index, which two lists in one view would both have. */
export function scrollItemNow(h: Handle, item: unknown, align: "start" | "nearest", smooth: boolean, inset: number, reveal: (row: Handle) => void): void {
  const arr = W?.items(h);
  if (arr !== undefined) { const want = unwrapValue(item); for (let i = 0; i < arr.length; i++) if (unwrapValue(arr[i]) === want) { if (W!.reveal(h, i, align, smooth, inset)) return; break; } }
  const row = rowShowing(h, item);
  if (row >= 0) reveal(row);
}
/** `rowOfView`: the index of the row of `h`'s list that holds `v` (the row itself, or anything in
 *  it), or -1. */
export function rowOfView(h: Handle, v: Handle): number {
  for (let x = v; x >= 0; x = parentOf[x]) if (parentOf[x] === h) return rowIndexOf(x);
  return -1;
}
/** The record at `index` brought into view: a windowed list by its window's ledger (its row built,
 *  kept far off, or not built at all); a list built in full, by that row's own reveal (`reveal`). A
 *  view that presents two lists has two rows at an index: the first list's is meant. */
export function scrollRowNow(h: Handle, index: number, align: "start" | "nearest", smooth: boolean, inset: number, reveal: (row: Handle) => void): void {
  if (W?.reveal(h, index, align, smooth, inset) === true) return;
  const row = readKids(h).find((k) => k >= 0 && rowIndexOf(k) === index);
  if (row !== undefined) reveal(row);
}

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
